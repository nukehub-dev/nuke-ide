# Python Backends

`python/ffn_service.py` is the only process that imports foamForNuclear. It is a one-shot JSON service: one `--request <file.json>`, exactly one JSON object on stdout, progress on stderr.

## Contract

- The module imports without foamForNuclear. `HAS_FFN` is a `find_spec` probe, and the upstream import is lazy.
- `main()` reads the request, redirects library stdout to stderr for the operation, then prints the single result object to the real stdout.
- A malformed request or a failed operation still prints one JSON object and exits non-zero.
- Every result carries `success`, `findings`, and an optional `error`. Build, run, and summary results also carry their operation-specific fields.
- Request validation runs before dependency gates, so missing `projectName`, `templateId`, `outputDirectory`, project file, or case directory is reported identically in every profile.
- The bridge never accepts raw OpenFOAM dictionaries or shell commands.
- Spawn requests carry an optional `bashrc` that Node uses only to wrap the process. Node strips `bashrc` and `pythonCommand` before writing the request JSON, so the Python service never sees either transport field.

## OpenFOAM source script

The local project runtime profile can override nuke-core Python and `openfoamStudio.bashrc` for the saved project path. When a source script is configured, Node validates that the path is an existing, non-empty regular file and spawns the bridge as:

```text
/bin/bash -lc 'bashrc="$1"; shift; bridge=("$@"); set --; source "$bashrc" || { printf "%s\n" "nuke-openfoam-source-failed" >&2; exit 97; }; exec "${bridge[@]}"' \
  openfoam-studio <bashrc> <python> <ffn args...>
```

The script path and bridge argv are separate arguments, so spaces and shell metacharacters in the path are data rather than shell source. The same wrapper covers one-shot probes/catalogs/builds/runs/summaries/handoffs and `runCaseStream`; the selected interpreter's directory still leads `PATH`. A source script that returns nonzero exits 97 with the marker, and the operation reports `openfoam.source-script-failed`; the bridge never continues against ambient OpenFOAM. A script that calls `exit` terminates the wrapper shell before the guard and is reported as a generic service exit, but it still cannot run the pinned launch.

A missing path, a directory, or an empty file returns `openfoam.invalid-bashrc` in the operation's normal failure envelope before any process starts; `checkEnvironment` additionally reports `missing: ['OpenFOAM source script']`. The preference is unsupported on Windows. An empty value inherits the IDE process environment, which is the path to use when NukeIDE was launched from a sourced OpenFOAM shell.

## Operations

| `operation`                | Required input                                                                              | Result fields                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `checkEnvironment`         | none                                                                                        | `ready`, `offbeatReady`, interpreter, component availability, `missing`, findings              |
| `listSolvers`              | none                                                                                        | fixed solver catalog with `available`                                                          |
| `listTutorials`            | none                                                                                        | fixed template catalog with `buildable`, `parameters`, `limitations`                           |
| `buildCase`                | `outputDirectory`, `projectName`, `templateId`, `parameters`                                | `state`, `projectFile`, `caseDirectory`, `files`, findings                                     |
| `runCase`                  | `projectFile`                                                                               | solver metrics, `residuals`, `logFile`, `logTail`, `artifacts`, `runtimeObservation`, findings |
| `runCaseStream`            | `projectFile`                                                                               | `jobId`, initial events, findings                                                              |
| `runCaseStreamEvents`      | `jobId`, optional `after` cursor                                                            | `status`, bounded events, `nextSequence`, `hasMore`, terminal result                           |
| `cancelRun`                | `jobId`                                                                                     | `found`, `cancelled`, job status, findings                                                     |
| `summarizeResults`         | `caseDirectory`                                                                             | solver metrics, `residuals`, `artifacts`, findings                                             |
| `discoverOpenMcDomains`    | `modelDirectory` or `statepointPath`                                                        | candidate cells/materials/universes, `source`, findings                                        |
| `previewOpenMcNuclearData` | `projectFile`, `statepointPath`, `modelDirectory`, `energyGroups`, `delayedGroups`, `zones` | `stateName`, `energyGroups`, `precGroups`, zone summaries/ranges, findings                     |
| `applyOpenMcNuclearData`   | same as preview                                                                             | `state`, `projectFile`, `patchedProjectFile`, zone summaries, `changedPaths`, findings         |

Node strips `pythonCommand` and `bashrc` from the payload, sets `operation` when absent, uses the selected interpreter or resolves the default through nuke-core, and optionally wraps the spawn in the validated source script.

## Environment probe

The probe checks:

- An actual `import foamForNuclear`, plus `importlib.metadata.version("foamForNuclear")` against `v2512`.
- `WM_PROJECT_VERSION` against ESI `v2606` and an existing `WM_PROJECT_DIR`.
- `GeN-Foam` and `offbeat` on `PATH`, checked separately.
- `foamlib` import and distribution version.
- `blockMesh` on `PATH` for generated serial and parallel cases.
- `mpirun` and `decomposePar` on `PATH` for parallel cases.
- Optional `openmc` import and distribution version.

`ready` covers GeN-Foam and `offbeatReady` covers OFFBEAT. Both require compatible foamForNuclear and ESI OpenFOAM, an importable foamlib, and `blockMesh`. `offbeatAvailable` reports the executable separately. Run checks `mpirun` and `decomposePar` for requests with more than one process. Missing dependencies use stable `openfoam.*` findings.

The browser projects the normalized probe onto the active solver. The Case environment card and `openfoam-studio.toolchain` status bar update from that probe when the active template changes.

Custom runtime discovery checks the selected executables on PATH and reads the Gmsh header when a source is selected. Legacy ASCII 2.2 meshes in metres can flow through `gmshToFoam` directly. Other Gmsh inputs require the Python Gmsh package. The saved-field reader probe imports PyVista with VTK in the unsourced project interpreter.

The explicit remote connection check uses the existing OpenSSH transport with strict host-key checking. Its Bash probe sources the configured setup and only reads the OpenFOAM version and command availability. It reports stable setup, connection, and missing-tool findings without returning SSH stderr. A successful Slurm check establishes required command availability in the SSH session. Missing accounting and cancellation commands are warnings. Allocation, partition access and compute-node runtime are verified when the scheduler launches a job.

## Guided build

`buildCase` maps the `.nuke-openfoam` state onto the foamForNuclear API:

1. `mesh.BlockMesh(region=...)` and a cube spanning the structured cross-section and height with the axial cell count.
2. `walls` (front/back/left/right), `top`, and `bottom` faces.
3. `TimeFolder(0)` with `defaultFlux`, neutron-flux dimensions, an initial field, and the project boundary conditions.
4. `NeutronicsSolver(region=..., solver="diffusionNeutronics", mesh=...)` with `ddtSchemes["default"] = "steadyState"`. The default flux is bound to the solver's `fields` and `timeFolder` so the pinned API exports the initial field and the reactor-state file.
5. `NuclearDataState` / `NuclearDataZone` from the project zone data.
6. `Case(caseFolder=...)`, `solvers`, `timeFolders`, and `settings` (`GeN-Foam`, end time, time step, write control/interval, adaptive stepping).
7. `export_to_openfoam()`.

Parallel cases set `decomposeParDict.numberOfSubdomains` before export. The build writes `<outputDirectory>/<projectName>.nuke-openfoam` and `<outputDirectory>/<projectName>/`, then returns the state and the generated file list. It never runs preprocessing or the solver.

The default guided parameters are the 1.5 m, 150-cell, 0.1 m × 0.1 m slab with the tutorial one-group cross sections, six delayed groups, and `endTime=1`, `deltaT=1e-9`, `writeControl=adjustableRunTime`, `writeInterval=1`, `runTimeModifiable=True`, `adjustTimeStep=True`.

## Templates

`buildCase` dispatches on `templateId`:

- `slab-1d-1g` builds the guided block-mesh slab described above.
- `2d-fftf` builds a fixed reduced wedge core with five radial zones (`DRI_IFU`, `DRI_OFU`, `DRI_CR`, `DRI_GPL`, `DRI_GEM`), one-group diffusion, and sodium one-phase thermal hydraulics. Parameters are power, inlet temperature, mass flow, transient/steady, end time, time step, and processes.
- `3d-small-esfr` builds a fixed reduced sector core with five radial zones (`innerCore`, `outerCore`, `radialReflector`, `follower`, `upperReflector`), the tutorial one-group reference cross sections with eight delayed groups, and sodium one-phase thermal hydraulics. Axial zones fold into the radial bands, control rods stay withdrawn, perturbed cross-section states are omitted, and there is no thermo-mechanical mesh expansion. Parameters are power, inlet temperature, mass flow, transient/steady, end time, time step, and processes.
- `msr` builds a fixed reduced wedge sector with four radial bands (`main_fd`, `intermed`, `hx`, `pump`), the tutorial six-group reference cross sections with eight precursor groups and liquid-fuel precursor drift, Boussinesq molten-salt properties, a fixed-temperature heat exchanger, and laminar one-phase thermal hydraulics. The closed tutorial loop folds into radial bands with inlet-driven through-flow, the pump momentum source is omitted because the pinned `Pump` wrapper cannot be constructed or exported, perturbed cross-section states are omitted, and the staged tutorial sequence folds into one coupled case. Parameters are power, inlet and heat-exchanger temperatures, mass flow, transient/steady, end time, time step, and processes.
- `htgr` builds a fixed reduced HTR-10 pebble-bed sector with two radial bands (`core`, `reflector`), representative one-group diffusion cross sections (the tutorial is thermal-hydraulics-only with Serpent-mapped power and carries no neutronics set), the `NuclearSteadyStatePebble` power model with the tutorial pebble/TRISO radii, material coefficients, and particle count, and constant-property helium one-phase thermal hydraulics (the pinned API has no helium class; the tutorial perfect-gas polynomial is omitted). The Gmsh pebble mesh, pebble-wise mappings, defueling-chute upflow, and porousKEpsilon turbulence are omitted; the builder writes a uniform `powerDensityStructure` field at time 0 because the pinned Python API exports the pebble entry as `powerDensityNeutronics` while the solver reads `powerDensity`. Parameters are power, inlet temperature, mass flow, transient/steady, end time, time step, and processes.
- `generic-pwr` builds a fixed 2D r-z OFFBEAT rod from `mesh.rod_2d_rz` with UO2/MOX fuel, Zircaloy/SiC cladding, a gap/FGR model, burnup, and a time-dependent linear heat rate. Parameters are the material cards, power history, burnup model, linear heat rate, initial temperature, end time in hours, axial slices, and processes.

Unsupported template ids and unknown parameter keys return `openfoam.unsupported-template` or `openfoam.unknown-parameter` before any dependency gate. Reference-only cards stay in `listTutorials` with a `limitations` reason.

## Run and streaming

`runCase` validates `.nuke-openfoam`, checks the selected solver, and exports the case. Serial runs use FFN preprocessing and execution. Parallel runs use FFN preprocessing and a fixed `mpirun` argument list with the solver exit status checked directly. Both use a fresh solver log for the attempt. The Node backend owns the run timeout (`timeoutSeconds`, resolved from `openfoamStudio.runTimeoutSeconds` with a 3600 s default and 604800 s cap, stripped from the bridge payload); the bridge never receives it. The bridge result carries a bounded `runtimeObservation` from its own process (OpenFOAM version and distribution, Python and foamForNuclear versions); Node parses it into the attempt-owned runtime record. An unavailable value stays explicit.

`--stream` tails the solver log and writes bounded NDJSON events (`start`, `progress`, `log`, `done`, `error`). Node assigns sequence numbers, retains a bounded ring, and sets `hasMore` when another event page is available. The browser drains retained pages before finalizing the run. Cancellation takes priority over a late solver success event. `runCase` provides the blocking fallback.

The run result includes the solver log, residuals, and artifacts. GeN-Foam pulls the last k-eff from its log and falls back to `uniform/reactorState`. OFFBEAT reports `fissionGasReleasePercent` from its last `fgr%` line. Artifacts include the case directory, solver log, reactor-state files, and CSV/VTK files, bounded to 250 entries. A failed run returns the available log tail and artifacts.

### Saved volume fields

`ffn_fields.py` inventories the most recent 200 positive times for supported wedge-template (FFTF, SmallESFR, MSFR, HTGR), OFFBEAT, and custom regions. HTGR adds the saved `Tfav.nuclearSteadyStatePebble` pebble fuel temperature field. It checks the field class and seven OpenFOAM dimensions, accepts uncompressed or gzip field files, and requires each processor shard to contain the requested field. Inventory uses the standard library. Export uses PyVista's serial or decomposed reader in the selected Python environment and does not source the solver shell.

The export keeps VTK volume connectivity and the selected cell array, with one component for scalars or three for vectors. The legacy ASCII `.vtk` format lets the shared viewer derive the exterior for supported volume cells. The file name incorporates the region, time, field, and a fingerprint of the source field and mesh file metadata. Matching files are reused and new files are published atomically in the attempt's `fields/` directory.

Run playback converts the requested compatible quantity across the enabled regions. Each requested directory name must be unique at the corresponding numeric time on every required shard. For comparison, the bridge reads the solver's internal field lists directly because VTK can downcast them to float32. It verifies cell counts and checks the values against the VTK geometry for each shard, then writes doubles with 17 significant digits. The native field path accepts uniform values and ASCII or declared binary lists, including gzip. When precision or cell order cannot be verified, playback can use the ordinary VTK export and difference is unavailable for that frame. Regions keep separate point IDs across interfaces. The fingerprinted cache under `frames/` retains up to 16 exports totaling 512 MiB per attempt, with a 256 MiB limit per file. Remote attempts use the reconstructed writes downloaded to the local saved case. [VTK reader precision contract](https://vtk.org/doc/nightly/html/classvtkOpenFOAMReader.html)

### Saved point probes and cut planes

`openfoam_sampling.py` reuses the serial or decomposed field reader, with a temporary case marker outside the source when needed. Each read requires the exact directory name on all saved shards and the declared field class, dimensions, and units. Point history reads up to 200 positive local writes and records an explicit status for an outside point, missing field, or unavailable write. A value comes from the cell containing the point in the chosen region. The point preview draws the mesh bounds and the probe marker.

Verification studies pass an optional exact write to point-history mode. The sampler uses the same containing-cell sampling and CSV provenance as a full history. A missing or ambiguous write yields an unavailable sample.

The cut plane intersects a single region's volume cells at the selected origin and normalized normal. It exports triangles with their source cell values and a CSV row at each triangle centroid. Point and plane exports use native solver time units and metres for coordinates, with the attempt ID, sample name, region, method, and exact write label in the CSV. Plane exports are limited to 50,000 triangles and individual files to 64 MiB. Exports are published atomically under `samples/` beside the saved `case/` directory.

`profileRun` reads one exact write through the same field reader. It samples 2–500 evenly spaced stations including both endpoints, reports distance along the line in metres, and keeps outside or missing stations as explicit statuses. The line CSV records `distance_m`, position, status, and scalar or vector values along with the attempt ID, region, field identity, exact write, units, and sampling method. Saved definitions keep their display-unit endpoints. The frontend converts them to metres before requesting the profile.

`openfoam_analysis.py` measures created cut planes and named patches from one exact write. Plane results integrate the actual intersection-triangle areas, report the area-weighted scalar mean or component means, and compute signed volumetric flow as `Σ area × U_cell·normal` when a compatible written `U` exists. Zero-area, degenerate, and coplanar/duplicate-triangle cuts get explicit findings instead of an integral. Named patches reuse the patch-history reader, prefer a compatible solver-written `phi` when the exact write and patch report exist, and otherwise label the velocity estimate. Patch and plane results state the outward/normal sign convention and unit source.

`measureSurfaceHistory` applies the same integrals to up to 200 local writes. Missing fields, ambiguous processor times, and unusable cuts produce rows with findings and no value. It publishes one CSV in the attempt's `samples/` directory with per-write status, metrics, units, flow source, and optional plane origin and normal. History requests leave the saved case untouched.

### Saved model metrics

`ffn_model_metrics.py` finds the latest positive time directory shared by all shards and samples that single write. It uses the FFN field reader's class, dimension, and per-rank checks. The bridge reports the written time in seconds for the wedge templates and hours for the fixed OFFBEAT rod.

- Wedge-template (FFTF, SmallESFR, MSFR, HTGR) inlet and outlet temperature use `sum(T_i × A_i) / sum(A_i)` over the saved patch faces. Temperature rise is outlet minus inlet. The wedge target multiplies the full-core input power by the saved angle divided by 360°. The fuel-pin power uses the last `Total power in nuclearFuelPin` line within the matching solver time and is reported only for the fuel-pin templates (FFTF, SmallESFR); MSFR and HTGR carry no such solver summary. GeN-Foam reports the globally reduced wedge value, including in MPI runs. Its scope is the modeled fuel-pin structures. HTGR adds `peakPebbleFuelTemperature`, the maximum of the saved `Tfav.nuclearSteadyStatePebble` field over the fluid internal mesh.
- OFFBEAT peak temperature is `max(T)` over the `fuel` cell zone. Peak rod displacement is `max(||D||₂)` over the internal rod mesh, in metres on the wire and millimetres in Results. These are cell extrema at the sampled write.

A missing patch, field, cell zone, reader, or log line yields a finding alongside metrics that could be measured.

## Custom case driver

`openfoam_custom.py` generates structured single-region `icoFoam` and `buoyantPimpleFoam` cases. `blockMesh` or `gmshToFoam` generates the topology, then `checkMesh` verifies it. Named Gmsh patch roles set the polyMesh patch types and boundary conditions in the generated velocity and pressure fields. Non-native Gmsh input is converted in a temporary directory through Gmsh, including explicit millimetre scaling.

`openfoam_thermal.py` writes constant-density sensible enthalpy, k–ω SST and a volumetric `qDot` field. A finite-volume source reads `qDot` into the energy equation. `openfoam_heating.py` turns the fixed-source tally's eV/source and source rate into watts per OpenMC bin. Separable rectangular overlap distributes each bin's power, checks full coverage and conservation, and reorders the mapped W/m³ by verified OpenFOAM cell centres.

For named conjugate meshes, `openfoam_regional.py` validates first-order tetrahedra, disjoint physical volume groups, and named surfaces. It normalizes the selected groups to `fluid` and `solid`, scales coordinates to metres, and uses `gmshToFoam` followed by `splitMeshRegions -cellZonesOnly -useFaceZones`. Each generated mapped wall must cover the full selected physical interface. The paired patch names are normalized for the existing interface fields and heat report. Build changes fluid patch types to their assigned roles, fixes the exposed solid temperature, and requires both regional checks to pass with one connected region each. The named mesh profile supports local MPI: decomposition writes one `system/<region>/decomposeParDict` per discovered region, and runs decompose/reconstruct with `-allRegions`.

Thermal runs write OpenFOAM `surfaceFieldValue` reports for signed and absolute mass flux, mass flux weighted by temperature, and patch pressure. `volFieldValue` reports the integrated source and peak cell temperature. `wallHeatFlux` reports conducted heat for configured thermal walls. Patch history prefers these solver reports and estimates mass flux from written velocity and face areas when the reports are absent. Sensible energy is referenced to inlet temperature. The sampler integrates cell inventory over volume and computes its time derivative from consecutive writes. The residual adds wall heat to source power, then subtracts outward sensible heat and the storage rate. The relative residual uses the largest magnitude among those terms. Heat balance inputs come from the immutable run snapshot. A custom continuation validates the original field headers, seeds the chosen time in a separate case, and restores the same heating field for a heated continuation.

For a tetrahedral Gmsh mesh, the mapper intersects relevant OpenMC tally voxels with each first-order tetrahedron and divides overlapping bin power by actual CFD volume. The preview reports uncovered power and refuses overlapping CFD cells. The project stores the source grid and the target mesh kind. The driver recomputes cell values on build from the checked mesh.

Custom MPI launches use a stream-owned process group, simple axial decomposition, and `reconstructPar` after a successful solver exit. Run folders retain reconstructed outputs and the preprocessing and reconstruction logs. Build previews export native `checkMesh` cell fields for non-orthogonality, skewness, volume and neighbouring volume ratio, with the region's original OpenFOAM cell labels and any verified checker cell masks.

`openfoam_cht.py` creates a conformal two-block mesh and uses `splitMeshRegions -cellZonesOnly -overwrite` to derive the fluid and solid meshes and their mapped interface. It checks both groups and retains each region's own log, even when one fails. The regional temperature fields use the coupled thermal boundary on both sides and a fixed temperature at the solid exterior. Interface reports read the actual integrated `wallHeatFlux` in watts on both sides at common times. Positive values enter the named region. MPI preprocessing and reconstruction use `-allRegions` with one decomposition dictionary per region.

`openfoam_remote.py` uses a fixed Bash worker with noninteractive, host-key-checked SSH. Direct worker cancellation checks process identity before signaling its group. Slurm submits with an attempt-specific job name and tracks the scheduler ID. For a stopped parallel job, retrieval reconstructs the selected exact time under a remote lock. The archive reader accepts regular field, report and log files under allowlisted paths. The local importer checks the required field headers and writer footer before publishing the time directory.

Heated-block sweeps freeze the custom state and vary one refinement factor or fixed time step per attempt. The planner guards the cell-count limit and requires compatible write and end times. Attempt records and comparison exports carry the latest common solver report time, pressure drop, weighted outlet temperature and peak cell temperature.

Generic scalar and vector inventories read the declared OpenFOAM dimensions and preserve exact saved time directories. The patch sampler integrates outlet velocity normal to the saved boundary faces and evaluates area-weighted pressure and temperature differences. A CSV under the attempt or external project stores available values by time. The FESTIM preflight requires compatible velocity, temperature, and turbulent viscosity dimensions and a supported serial topology.

### Boundary previews

`inspectGmsh` reads named physical patches from the converted mesh before role assignment. It returns the source SHA-256 and units as a revision. Build rechecks the revision before and after Gmsh conversion. Legacy drafts can still rely on boundary-name validation.

`openfoam_boundaries.py` reads the patch surfaces independently of the volume quality export. It writes a bounded ASCII VTK polygon mesh with a `boundaryId` cell array. The inventory carries each tag's region, name, face count, geometry signature, and generated pairing where present. A missing PyVista installation or an oversized surface leaves the mesh inventory available for role assignment.

## Results summary

`summarizeResults` reads `log.GeN-Foam`, `log.offbeat`, or an explicit log path. It uses the same solver-specific metrics and latest initial residual per equation as Run. Missing logs and missing GeN-Foam k-eff values are reported as findings.

## OpenMC nuclear-data handoff

`discoverOpenMcDomains` reads `model.xml`, a legacy XML set, or a statepoint summary and returns candidate cells, materials, and universes with suggested unique zone names and fuel-fraction estimates. It uses stdlib XML parsing, optional `h5py` for summaries, and no OpenMC runtime.

`previewOpenMcNuclearData` and `applyOpenMcNuclearData` convert selected OpenMC domains into foamForNuclear `NuclearDataZone` arrays with `NuclearDataZone.read_from_openmc`.

The handoff:

1. Validates the request before any dependency gate: project and statepoint paths, model directory, finite strictly increasing energy edges (at least two), positive unique delayed groups, unique non-empty FFN zone names, domain names, `domainType` (`cell`, `material`, `universe`), fuel fractions from 0 to 1, `stateName`, `scatteringMatrixNumber` (1-6), and `isPrompt`.
2. Reads and validates the `.nuke-openfoam` state. Nuclear-data findings are ignored because the handoff replaces that section; other findings block the operation.
3. Requires `foamForNuclear` and `openmc` in the selected interpreter and returns `openfoam.missing-ffn` or `openfoam.missing-openmc` otherwise.
4. Loads the model from `model.xml` (`openmc.Model.from_model_xml`) or the legacy `geometry.xml`/`materials.xml`/`settings.xml` set (`openmc.Model.from_xml`). A missing or unreadable model returns `openfoam.openmc-model`.
5. Reads `openmc.StatePoint(statepointPath)` and links a summary so OpenMC MGXS can resolve domains. A `summary.h5` next to the statepoint or in the model directory is used when present; otherwise the model geometry supplies the cell, material, and universe lookups and an `openfoam.openmc-summary` info finding records the fallback.
6. Resolves each selected name as a cell, material, or universe. An explicit `domainType` limits the search; without one, a name matching more than one kind or more than one entity is refused as ambiguous. The model root universe is the FFN `rootDomain`.
7. Builds `openmc.mgxs.EnergyGroups` from the edges and calls `NuclearDataZone.read_from_openmc` for each selection with the linked statepoint, delayed groups, root domain, and the supported `scatteringMatrixNumber`/`isPrompt` options. Unreadable or missing tallies return `openfoam.openmc-tallies`. The pinned FFN API always reads scattering matrices P0-P5, so keep `scatteringMatrixNumber` at 6; a lower request falls back to the full read and adds an `openfoam.openmc-scattering-order` info finding. `isPrompt` must match how the OpenMC tallies were generated.
8. Serializes the FFN list-like attributes (`NonUniformList`, `Matrix`) into finite JSON arrays: `fuelFraction`, `removalXS`, `nuFissionXS`, `powerXS`, `scatteringMatrixP0`, `discFactor`, `chiPrompt`, `chiDelayed`, `inverseVelocity`, `diffusionCoefficient`, `integralFlux`, `decayConstant`, and `delayedFraction`. Raw FFN dictionaries are never written.

The preview returns zone name, fuel fraction, group counts, and min/max/mean ranges for removal, nu-fission, and diffusion. It writes nothing. The apply writes a patched `<stem>.openmc.nuke-openfoam` beside the original, records `nuclearData.provenance` (`source: openmc`, statepoint path, model directory, state name), updates `metadata.modified`, and returns the state plus changed paths. It never overwrites the original project and never runs OpenFOAM.

The real-profile test is gated by `NUKE_E2E_FFN=1` plus `NUKE_E2E_FFN_OPENMC_STATEPOINT` (statepoint path) and `NUKE_E2E_FFN_OPENMC_MODEL` (model XML path or directory). It skips cleanly when any is unset.

## Mesh inspection

`build_preview` writes one artifact per checked region (`mesh.vtk` and, for a fluid–solid case, `mesh.solid.vtk`) and retains a versioned `mesh-inspection.json` sidecar. `openfoam_mesh_inspection.py` computes exact finite counts, bounds, and a bounded histogram for `nonOrthoAngle`, `skewness`, `cellVolume`, and `cellVolumeRatio`; it also exposes matching named Gmsh cell zones and verified checker cell sets. Single-region `checkMesh -writeFields` output can land in `constant/`, so the preview stages those arrays at time `0` before the VTK read. A failed check keeps the owned logs and any readable region; the envelope records each region's artifact reference, size, fingerprint, check state, log, and unavailable reason. A selected typed range is evaluated server-side, while a bucket-aligned range uses the exact local counts. `inspectMesh` re-reads project-owned artifacts and never rebuilds or runs.

OpenFOAM v2606 writes `-writeChecks json` as `checkMesh.json` for a regionless mesh and `checkMesh_<region>.json` for `-region <name>`. The structured report supplies the region cell count and aggregate error counts. Failed topology and geometry checks additionally write `cellSet` files under `constant[/<region>]/polyMesh/sets`; `-writeSets vtk` writes only set geometry under `postProcessing/<pointsInstance>/<setName>/<setName>.vtp`, so membership comes from the `cellSet` files, not the geometry. The preview writes a temporary original-label volume field, reads it with the quality arrays, and stores it as `nukeCellId` in the artifact. Checker masks are built from those labels, so an arbitrary VTK cell order still selects the same OpenFOAM cells. Face and point sets, stale labels, partial lists, duplicate labels, out-of-range labels, missing masks, and masks that disagree with the current labels stay unavailable with a named reason. The dock keeps Gmsh zones and checker sets as separate labeled sources.

## Derived geometry

`exportRunDerivedView` reads one exact saved frame through the same native field reader as playback. Temperature isosurfaces convert cell values to points with the unweighted incident-cell mean and contour by marching cubes. Streamlines seed deterministically on a saved inlet patch, offset inward into the containing cells, advance with midpoint integration and containing-cell velocity, and stop at mesh exits, invalid values, or step/length/point budgets. The reader returns a bounded PolyData `.vtp` with the source array or `speed`, plus field range, seed accounting, integration settings, termination counts, and a source fingerprint. Node rechecks the attempt-owned `derived/` path, VTP header, 64 MiB artifact budget, 250k point/cell budget, and cache identity before the browser sees it. External cases are rejected.

## Thermal fixture and budget

`openfoam_thermal_benchmark.py` has two readers. `measureThermalBenchmark` reads cell-centre `T`, paired interface patch values, and `wallHeatFlux` from the bundled two-solid geometry. `measureHeatBudget` enumerates the saved case boundaries, reads regional wall and advective patch reports at the exact write, and ties sources and compatible inventories to the same selection. The fluid sensible heat datum comes from the attempt snapshot. A generated uniform CHT enthalpy source is integrated over the written region volume. A boundary or inventory can be unavailable while the other terms remain usable. The shared evaluator checks measurement provenance before building the residual. Real solver tests use the thermal, heated, and CHT gates. With `includeHeatSeries`, the same two exact writes also return `thermalSeries`: per-term signed power histories from wall and advective reports, declared-zero bases, sample counts and largest spacing, the exact endpoint writes, and endpoint inventories. Conflicting duplicate timestamps stay visible instead of being averaged. `openfoam_thermal_benchmark.py` also builds and measures the single-solid transient slab (`transient-slab-sine`) used by `openfoam-transient-slab.ts`; its builder freezes the mesh, `deltaT`, write interval, cell-average sine initialization, fixed ends, and adiabatic sides.

## Why no raw dictionaries

The project schema is the stable contract. foamForNuclear owns the template file layout and the custom driver owns the structured OpenFOAM exports. Keeping dictionaries out of the project means the bridge can follow the pinned FFN API without exposing a second, fragile authoring surface. Editable copies are the one bounded exception: a Node tokenizer edits direct numeric `system/controlDict` entry spans (≤64 per change; legacy single-`endTime` requests still work) in an owned copy, never in the imported source.

## Dependencies

The extension does not add foamForNuclear to a package registry entry. FFN and OpenFOAM are system/source installs, and the selected nuke-core interpreter is probed for them. See [Coverage and Limitations](../user/coverage.md) for the supported line.

### Complete local checkpoints

The checkpoint inventory matches the solver's required fields and checks the written field footer so truncated writes are excluded. For stopped local MPI attempts it can also inspect every expected processor folder at an exact common write. A reconstructed directory takes precedence, matching the continuation path. Remote download inventory continues to inspect only locally received reconstructed writes.
