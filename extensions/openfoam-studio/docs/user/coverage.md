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

- Empty-project landing page: a **No OpenFOAM project** onboarding card with New project, Open project or case, and Create with AI, followed by the Starter templates gallery and the reference library. The five-tab workbench appears only after a project is created or opened. A dirty-project template switch uses the IDE confirmation dialog.
- First-run guidance: a session-dismissible **Quick start guide** above the Case environment checklist and active project form offers **Review environment**, **Save project**, and **Build and run**. The header **New project** action opens the template picker. The landing page offers **Use template** on each buildable card and **Create with AI** when NukeAI is available.
- Run guidance: a single **Next step** card leads the Run tab with **Environment missing**, **Build first**, **Ready to run**, or **Running** and one contextual action; the readiness checklist stays below it.
- Results guidance: the empty state names the exact next action, a **Report** card names the Markdown contents and the `<stem>-results.md` path beside the project, and **Compare runs** compares the latest two session runs after the second run exists.
- **Compare with saved attempt** displays two saved attempts from one project with linked cameras, compatible color scales, and independent time and region selection. **Show difference** renders current minus reference with a zero-centered scale when both panes share one write, region set, quantity, and verified cell order. Remote attempts use locally downloaded writes.
- Saved attempts support search and outcome, solver, and origin filters. A pinned reference can show differences between saved input snapshots.
- **Results** keeps one project reference and switches among **Overview**, **Fields**, and **Sampling** over the same attempt, region, written time, and field selection. Attempt names and notes are editable display metadata; the reference ID is stored in the project.

- **Run Review** sits above the Run action for custom and guided cases. It reports the reviewed solver, target, ranks, mesh readiness, time and write settings, and grouped setup, runtime, mesh, and solver findings. A finding can focus the owning Case field, open an owned log line, select a named patch, or open an attempt-relative artifact. Cell and write estimates appear only when the retained build and settings support them; adaptive or unknown schedules say so. Opening the review never builds, saves, or launches.

- **Saved outcomes** show completion, convergence, conservation, and field availability independently. Convergence uses the latest initial residuals against the documented `1e-5` preset; conservation uses the measured signed interface or sensible heat balance for supported custom attempts; field availability follows the local write inventory. A completed solver with failed conservation is labelled that way, and missing evidence reads `unavailable` or `not evaluated`, not passed.

- **Benchmarks** evaluate a saved laminar channel against a versioned analytic plane Poiseuille reference with profile, section flow, and kinematic pressure gradient. **Mesh convergence** adds a three-grid GCI analysis to a spatial refinement sweep when realized sizes, one common verified write, compatible units and settings, and a fixed or justified time step are available. **Engineering report** exports one self-contained HTML file and matching JSON evidence from the reviewed attempt or study.

- **Run monitor** is a dockable chart over one selected attempt's owned log. It separates residual equations from Courant number, uses solver time when written times are proved and iteration when they are not, overlays one compatible pinned attempt, marks gaps, and links a chart sample to the exact Visualizer write. **Results outline** is a separate dockable tree of attempts, regions, patches, writes, saved samples, and the saved comparison; selecting a row does not change visibility, and closing an adjacent view returns focus to the row.
- **Pick point on mesh** and **Pick plane on mesh** place a sample from the visible field in Nuke Visualizer, then return it to Sampling as an unsaved draft. A plane pick snaps its normal to an axis and keeps coordinate units editable.
- Readiness rows show the effective interpreter, OpenFOAM source and version, and the configured SSH or Slurm target. Readiness rows link to the affected project Python, OpenFOAM source script, or remote profile and offer a scoped recheck. They never submit a run or create an attempt.
- NukeAI inspection and authoring: the header **Ask AI about this case** menu resolves up to twelve header actions against the visible dashboard — eight baseline actions (summarize, validate, explain the last run, diagnose the last run, edit template/custom parameters, create a project, explain a saved sweep, fix readiness) plus four evidence-bound actions (explain a captured finding, review a run, prepare a view, explain a study) that appear only once matching evidence is captured. A thirteenth, contextual **Explain this evidence** action sits beside a selected mesh or thermal row. Read actions never write; review findings, benchmark rows, and saved field selections are captured with bounded evidence and exact project/revision scope. Run-plan and view proposals are in-memory and link back to the ordinary review or field selection. Parameter edits preview a before/after diff, apply only on explicit confirmation, and keep a one-shot session undo; project creation starts unsaved with no build or run. Nuke Tools mirrors Validate, Explain, and Diagnose. The controls are absent when NukeAI is not part of the build.
- Project lifecycle: open, save, save as, new, recent paths, unsaved marker, validation, and `.nuke-openfoam` open handling.
- Environment checklist for foamForNuclear, foamlib, ESI OpenFOAM, the active template's GeN-Foam or OFFBEAT executable, MPI, and OpenMC.
- Blank custom projects save and reopen before choosing a solver. Structured authoring covers laminar `icoFoam`, heated `buoyantPimpleFoam`, and conjugate `chtMultiRegionFoam` on rectangular blocks and first-order Gmsh meshes with named patch assignments, including local MPI (named conjugate meshes decompose per region).
- Custom builds check the mesh and can open it in the native viewer. Named Gmsh patches can be picked and assigned before Build. The boundary preview also identifies both sides of generated fluid–solid interfaces. The runtime probe reports the chosen mesher, `checkMesh`, and the selected solver. Built meshes expose per-cell quality fields. Custom runs support local MPI and field reconstruction.
- Existing case folders and `.foam` markers open as read-only references. Supported scalar/vector volume fields, patch history, and logs are available from Results. A compatible serial single-region snapshot can prefill the FESTIM import.
- Buildable templates: guided `slab-1d-1g`, reduced 2D `2d-fftf`, reduced `3d-small-esfr`, and OFFBEAT `generic-pwr`, each with a fixed descriptor-driven parameter surface and a one-click **Use template** card on the landing page that creates an unsaved default-named project.
- Reference-only templates: `msr`, `htgr`, `sfr`, `offbeat-fuel-pin`, and `triso-benchmark`.
- Guided case build through the FFN API: structured block mesh, one nuclear-data zone, flux field with boundary conditions, `diffusionNeutronics`, steady-state ddts, and `GeN-Foam` time controls.
- 2D FFTF build: fixed five-region wedge mesh, one-group diffusion, sodium one-phase thermal hydraulics, steady or transient initialization.
- SmallESFR build: fixed reduced sector mesh, one-group diffusion with the tutorial reference cross sections, sodium one-phase thermal hydraulics, steady or transient initialization.
- Generic PWR build: fixed 2D r-z fuel rod, UO2/MOX and Zircaloy/SiC cards, ramp/constant power history, Lassmann/FBR burnup, and SCIANTIX fission-gas release.
- Run from `.nuke-openfoam`: rebuild, export, preprocessing, solve, streamed status/log/residuals, cancellation, and artifact collection.
- Results: GeN-Foam k-eff and power, OFFBEAT fission gas released when reported, residuals, session history, comparison, and artifact opening. The Markdown report `<project>-results.md` records the solver metrics, residuals, and artifacts beside the project file.
- Saved runs retain the input snapshot, case, solver log, and summary for each individual attempt. Completed FFTF and OFFBEAT runs expose supported cell fields by region and written time. Exports keep scalar or vector arrays and volume cells for the native viewer. **Open run in Visualizer** starts playback at the selected write, field, and region for saved custom, FFTF, and OFFBEAT attempts, with regional visibility, clipping, and a fixed color range.
- **Point probes, lines, and cut planes** keeps named sampling definitions in the project. Chart points and line profiles, compare exact common writes, preview placements and planes in Nuke Visualizer, or export CSVs from saved local and downloaded writes.
- Cut planes and named patches report area, area-weighted means, and signed flow at one write or across a history. History CSVs include exact writes, units, flow sources, and findings for gaps.
- Model metrics compare saved FFTF coolant and wedge power values or OFFBEAT fuel temperature and rod displacement at each run’s latest complete write.
- Saved sweeps compare up to five values for guided-slab inputs, FFTF coolant conditions, or heated and fluid–solid block refinements and time steps. Each saved plan freezes its inputs and resolved per-variant run timeout (default 3600 s, maximum 604800 s); later preference changes do not rewrite a saved plan. Verification studies save one exact write and up to five distinct measurements with optional absolute tolerances. Completed attempts remain available in Results. Retry a failed or interrupted variant and export the comparison as CSV or JSON.
- OpenMC to FFN nuclear-data handoff: auto-detect cells, materials, or universes from model XML, map them onto FFN zones, preview removal/nu-fission/diffusion ranges, then apply to a patched `.nuke-openfoam` copy with provenance. The apply never overwrites the original and never runs OpenFOAM.
- OpenMC Studio **Send to OpenFOAM Studio** seam from a completed run's statepoint.
- Project validation: solver and template identity, positive mesh/run values, matching group-vector lengths, unique patch names, supported boundary classes, and non-empty provenance paths when present.

## Template scope

- `2d-fftf` is a **fixed reduced 2D wedge core**, not the full FFTF LOFWOS loop model. Its representative one-group cross sections can be replaced through the OpenMC handoff.
- `3d-small-esfr` is a **fixed reduced sector**, not the full 3D Gmsh assembly mesh. Axial zones fold into the radial bands, control rods stay withdrawn, perturbed cross-section states are omitted, and there is no thermo-mechanical mesh expansion. Its one-group cross sections can be replaced through the OpenMC handoff.
- `generic-pwr` is a **fixed 2D r-z rod**. Its default 35,000-hour history is a full fuel-life case; use a short end time for a smoke run.
- The remaining reactor and fuel cards are catalog references only and cannot be built.
- Custom geometry is authored as a rectangular block or attached as a Gmsh mesh. Template geometry follows the selected template.

## Explicit limitations

- The OpenMC handoff requires the statepoint's foamForNuclear multi-group tallies and matching energy and delayed group vectors. It does not run OpenMC transport; it only reads an existing statepoint.
- OFFBEAT and GeN-Foam runtime behavior is only covered where the selected environment provides the built executables.
- No Docker image with FFN or ESI OpenFOAM; the supported paths are a registered existing tree and the managed local source installer.
- Structured custom builds target `icoFoam`, `buoyantPimpleFoam`, and `chtMultiRegionFoam`. Heated cases use constant fluid properties, k–ω SST, zero gravity, and configurable wall heat or inlet-temperature ramps.
- Conjugate authoring covers one fluid and one conformal isotropic solid with a fixed exterior temperature. Rectangular channels and named CAD and Gmsh tetrahedral meshes support local MPI. Both support uniform fluid heating, regional results, and heat balance across the shared interface.
- Toolchain registration records an existing ESI OpenFOAM `v2606` source tree under `~/.nuke-ide/toolchains/openfoam-studio`; registration itself does not modify that tree. When no suitable tree exists, the managed installer (**Install in terminal**, or **Repair in terminal** for an incomplete managed tree) downloads, clones, and builds OpenFOAM and foamForNuclear under `~/.nuke-ide/toolchains/openfoam-studio/src`, for the supported ESI OpenFOAM `v2606` and foamForNuclear `v2512` line. See [Toolchains](toolchains.md) and [Getting Started](getting-started.md#install-the-managed-toolchain). Project pins store a logical id; a missing pin resolves as unavailable rather than substituting another version. Native source scripts are registered on Linux/macOS; the managed installer refuses a manual macOS run without `--allow-macos` (the dashboard's Install/Repair actions add it automatically) because native macOS builds are not yet qualified. Windows cannot source a POSIX `etc/bashrc`, so run NukeIDE inside WSL or a Linux container instead. NukeLab image trees under `$NUKE_DIR` are preferred over ephemeral home installs.
- Mesh inspection covers both checked regions of a supported fluid–solid build, with a per-region artifact, fingerprint, check state, and log. It reports cell non-orthogonality, skewness, volume, and volume ratio; named Gmsh cell zones and verified v2606 checker cell sets are exact, while typed ranges are user-selected filters. A failed or partly failed check keeps its logs and any independently readable quality evidence. Face and point sets stay unavailable in this delivery.
- Derived views draw one temperature isosurface or inlet-seeded streamline layer at one exact write. They require an owned saved attempt with a three-dimensional volume field, `T` in kelvin, or `U` in `m/s`. Streamlines are steady within the frame; moving-time streamlines, pair-view overlays, and arbitrary calculators are out of scope.
- The thermal benchmark applies to the committed two-layer solid conduction fixture with the reviewed geometry, conductivities, temperatures, area, and steady window. A different fixture reports unavailable rather than being rescaled. Heat budgets include only measured boundary, interface, source, and storage terms; missing coverage is a named gap.
- Editable copies stage a bounded serial input set and edit direct, literal numeric `system/controlDict` entries (up to 64 per change; legacy single-`endTime` requests still work). They never edit the imported source, run the imported case, interpret directives, or expand includes or macros.
- Remote runs cover newly generated custom cases and one configured SSH host or Slurm cluster per submission. The remote profile's transfer timeout (60–86,400 s, default 1800) bounds stage/fetch transfers only. Downloads are verified against a worker-generated SHA-256 manifest before publishing, and **Clean up remote directory** removes only a stopped attempt's remote working directory. Checkpoint downloads require a stopped job and a complete written time. Continue a downloaded checkpoint locally from Results.
- Spatial heating accepts fixed-source OpenMC `heating` or `heating-local` on a regular 3D mesh matching the rectangular CFD block or overlapping a first-order tetrahedral CFD mesh. The tetrahedral preview reports unmapped watts. Results uses native solver reports when available.
- Continuation uses a complete written time from a stopped custom attempt. The saved attempt keeps the runtime that actually launched it; Continue compares that record with the proposed launch. Machine-local runtime overrides for saved projects stay in local IDE settings.
- Sweep variants run sequentially, one at a time, under the timeout frozen in the saved plan. After reopening the project, let any running variant finish and select **Resume sweep** or **Retry variant** to continue.
- Run reconnects to a live solver on the same IDE backend. The completed live-history table is session-scoped. Results and Sweeps read durable attempts from `<stem>.runs/`.
- NukeAI can validate a custom draft, diagnose a selected attempt, explain a captured finding or study, and prepare a view recipe. Confirmed, undoable edits cover unsaved blank drafts, descriptor-driven templates, supported numeric custom inputs, and roles on inspected named patches. Solver execution and raw dictionaries remain owned by Studio; a review or view proposal never launches or changes a selection until the user acts.
- The channel benchmark is an analytic laminar reference for the supported rectangular `icoFoam` channel, not a certification of arbitrary geometry, turbulence models, or nuclear templates. Its tolerances are a reviewed starting bound.
- The thermal fixture is independent of the flow benchmark. It verifies steady one-dimensional conduction at the reviewed write and does not certify transient conduction, radiation, contact resistance, temperature-dependent properties, or a fluid conduction layer.
- Mesh convergence needs three comparable spatial refinements with realized sizes, one verified write, compatible settings, and a fixed or justified time step. Strongly anisotropic, regional, or independently refined families report an unavailable reason. Time-step studies keep absolute-tolerance verification.
- Engineering reports record available evidence and named gaps; they do not invent a missing chart, benchmark, or field.
- Saved-attempt runtime evidence records the local launch and the observed solver environment. The same record is exercised through a fake SSH/Slurm transport; live remote qualification needs an authorized disposable target and is not yet claimed.
- The FFN Python API is beta. The bridge validates calls against the guided, FFTF, SmallESFR, and generic PWR builders.

## Readiness rules

- Custom cases report separate requirements for **Build mesh**, **Run locally**, **Run remotely**, and **View results**. **Test connection** is an explicit read-only check of the proposed remote runtime. Results reads local written fields through the project's Python environment.

- **Environment ready** checks foamForNuclear, foamlib, ESI OpenFOAM `v2606`, `WM_PROJECT_DIR`, `blockMesh`, and the selected solver on `PATH`.
- **Build case**: requires foamForNuclear and a workspace. It does not require OpenFOAM, GeN-Foam, or MPI because it only exports the case.
- **Run case** requires a ready environment and a validated project. Multi-process runs also require `mpirun` and `decomposePar`.
- **Summarize results**: reads the case directory and log; it never launches the solver.
- **Run sweep**: requires a saved sweep plan, a ready environment, a valid form for that sweep's template or custom case, and a workspace output directory.
- **OpenMC handoff**: requires foamForNuclear in the selected environment, a validated project, a readable statepoint, and a model XML matching that statepoint.
- **Run next step**: derives from live state only — an active run leads with Cancel, a missing or incomplete environment leads with Review environment, an unbuilt template leads with Go to Case, and a ready case leads with Run case.

## License boundary

The extension itself is BSD-2-Clause. foamForNuclear, GeN-Foam, OFFBEAT, and OpenFOAM are GPL-3.0. A distributed image that bundles them must carry the corresponding source, notices, and license text; the local source install documented in [Getting Started](getting-started.md) keeps that obligation with the user.
