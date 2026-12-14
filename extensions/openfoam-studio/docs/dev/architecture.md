# Architecture

OpenFOAM Studio follows the same extension layering as the other simulation surfaces: shared protocol in `src/common/`, a Node service in `src/node/`, and a Python bridge that owns the upstream API calls.

## Runtime flow

```text
Dashboard (browser)
  │  JSON-RPC over WebSocket
  ▼
OpenFOAMBackendServiceImpl (Node)
  │  temp request JSON, `--request` (and `--stream` for runs)
  ▼
python/ffn_service.py  +  python/ffn_stream.py
  │  lazy foamForNuclear import
  ▼
foamForNuclear Python API
  │
  ▼
ESI OpenFOAM v2606 + GeN-Foam / OFFBEAT
  │
  ▼
case directory, log, reactorState, CSV/VTK artifacts
```

The OpenMC handoff uses the same bridge with a different input: an OpenMC statepoint and model XML produce FFN nuclear-data zones, and only the apply step writes a patched project copy. Domain discovery reads model XML or an adjacent statepoint summary without importing OpenMC.

The Node service writes one temporary request file per call, spawns the bridge in the nuke-core selected Python environment, reads one stdout result object, and deletes the file. Progress from the bridge is stderr. Blocking jobs are killed on backend shutdown; streamed jobs keep a bounded event ring and can be cancelled with SIGTERM/SIGKILL on the process group.

## Shared protocol

`src/common/openfoam-studio-protocol.ts` owns:

- `OpenFOAMStudioBackendService` (Symbol) and `OPENFOAM_STUDIO_BACKEND_PATH = '/services/openfoam-studio'`.
- Environment, catalog, template parameter, build, run, summary, discovery, and OpenMC handoff shapes.
- Streamed run events (`FfnRunEvent`) and the start/poll/cancel contracts.
- An optional `bashrc` on every request that spawns Python; the frontend resolves an explicit request, a local project profile keyed by project path, then the `openfoamStudio.bashrc` preference and the Node service strips it before writing the request JSON.
- An optional `runtimeToolchain` on run and remote requests carries the resolver's applied selection into the frozen attempt runtime; without it, Node attributes the effective source script through the project pin, current pointer, or registered trees.
- The frontend-facing `FfnFinding` alias of the schema finding.

The public methods on `OpenFOAMStudioBackendService`, grouped by surface (result types are the `Promise<…Result>` signatures in the protocol file):

- Environment and catalogs: `checkEnvironment`, `getToolchainInstaller`, `listSolvers`, `listTutorials`.
- Guided build and run: `buildCase`, `runCase`, `runCaseStream`, `runCaseStreamEvents`, `cancelRun`, `summarizeResults`.
- Saved runs and fields: `listSavedRuns`, `updateRunDisplay`, `listRunCheckpoints`, `listRunFields`, `exportRunField`, `exportRunFrame`, `exportRunTemperature` (legacy surface export), `exportRunDerivedView`, `sampleRun`, `profileRun`, `measureRunPatch`, `measureSurfaceHistory`, `summarizeRunModel`, `readRunEngineeringInputs`, `compareRunInputs`, `readRunHistory`, `writeEngineeringReport`.
- Sweeps: `createSweep`, `listSweeps`, `startSweepVariant`, `verifySweep`, `exportSweep`.
- Custom and external cases: `customCase`, `previewCaseCopy`, `createCaseCopy`, `previewCaseEdit`, `applyCaseEdit`, `restoreCaseEdit`.
- OpenMC handoff: `discoverOpenMcDomains`, `previewOpenMcNuclearData`, `applyOpenMcNuclearData`.
- Toolchains: `listToolchains`, `registerToolchain`, `validateToolchain`, `removeToolchain`, `setCurrentToolchain`, `resolveToolchain`.
- Remote: `remoteJob`, `listRemoteCheckpoints`.

Custom case operations include a `previewHeating` call that accepts a separate Python interpreter for OpenMC. For tetrahedral mapping the request carries a checked VTK mesh export owned by the saved project and writes a derived heating preview in the same build folder. The frontend applies the returned power grid to the draft after user selection. `prepareFestim` returns the active attempt ID, exact time directory, mesh checksum and optional heating tally metadata with its case marker. A continuation carries a saved run ID, an exact time-directory name and a later end time. Node stages fresh copies of the selected time, initial fields, mesh and case dictionaries. The new run record stores the continuation point. `listRunCheckpoints` inspects only an owned stopped custom attempt, retaining complete reconstructed writes and common complete rank writes when no reconstructed directory shadows the write.

Every method returns a result object with `success`, `findings`, and an optional `error`; missing scripts or interpreters are reported before a process is spawned. `runCaseStream`, `runCaseStreamEvents`, and `cancelRun` are optional interface methods so a browser bundle can degrade to blocking `runCase` when an older backend lacks them.

## Toolchain registration

`src/common/openfoam-toolchain.ts` maps the existing environment probe to the generic `NukeToolchainDescriptor` contract from nuke-core. A descriptor records `kind: 'mixed'`, `backend: 'local'`, the canonical `etc/bashrc`, the source root, the GPL-3.0 notice, and validation versions for `openfoam`, `ffn`, and `foamlib`.

`src/node/openfoam-toolchain-store.ts` owns machine-local manifests below `$NUKE_OPENFOAM_TOOLCHAIN_ROOT` (default `~/.nuke-ide/toolchains/openfoam-studio`). Registration canonicalizes one user-selected `etc/bashrc` and writes `<id>/toolchain.json` atomically with private permissions and health `unknown`. Discovery reads registered manifests and one-level candidates from `$WM_PROJECT_DIR`, `$NUKE_DIR`, `~/openfoam`, `~/OpenFOAM`, `/opt`, and `/usr/lib/openfoam`, deduplicating realpaths. Ids are stable `openfoam-<version>` slugs, with a path-hash suffix for collisions. Removing a registration atomically retires its private directory and reserves its id. An in-flight probe checks the registration again before saving. The `current` pointer is a private atomic file, and its registration cannot be removed while selected.

Validation calls the existing `checkEnvironment({ bashrc, pythonCommand })` probe and maps its result: only `ready` is ready, missing components are `incomplete`, FFN/OpenFOAM mismatch findings are `incompatible`, and a failed probe is `broken`. Measured versions, health, and the checked time are persisted to the registered descriptor. The backend exposes `listToolchains`, `registerToolchain`, `validateToolchain`, `removeToolchain`, `setCurrentToolchain`, and `resolveToolchain`; the browser sends only opaque ids and the user-selected absolute bashrc. Resolution is explicit, project, preference, then current. `src/browser/openfoam-toolchain-provider.ts` contributes these manifests to nuke-core as the `openfoam-studio` provider.

`src/browser/openfoam-toolchain-service.ts` applies the resolved bashrc/Python command to RPC spawns. Project runtime selections still win; an unresolved project/global pin throws before a spawn instead of inheriting a different OpenFOAM. The Environment card renders the provider panel; registration itself only records an existing tree and never clones or builds — cloning/building happens only through the separate, explicit managed-installer terminal plan (**Install in terminal** / **Repair in terminal**, which adds `--allow-macos` on macOS). See [Toolchains](../user/toolchains.md) and the [generic provider contract](../../../nuke-core/docs/dev/toolchain-providers.md).

## Streaming jobs

- Python `--stream` writes one compact NDJSON event per line: `start`, `progress`, `log`, `done`, `error`.
- Events carry a bounded phase, time, dt, k-eff, power, residual, log line, message, and terminal result.
- `SolverLogFollower` tails `log.GeN-Foam`/`log.offbeat` incrementally, caps bytes/lines per poll, and strips malformed scalar tokens.
- Node assigns monotonic sequence numbers, keeps at most 2000 events per job, returns at most 500 per poll, and prunes finished jobs.
- `cancelRun` marks the job cancelled and signals the process group; the terminal poll reports `cancelled`.
- The dashboard polls every 600 ms and retries connection failures without stopping the solver. `listSavedRuns` includes `activeStream` for the saved project's active non-sweep job on the same backend. Reopening the project replays the retained events. A project cannot start a second saved stream while the current job is active.

## Project state

`src/common/openfoam-state-schema.ts` owns `OPENFOAM_STATE_SCHEMA_VERSION = '0.1.0'` and the `OpenFOAMCaseState` shape:

- `metadata` — name, optional description, timestamps, and recorded template parameters.
- `solver` — `GeN-Foam` or `OFFBEAT`.
- `templateId` — guided, reactor, or fuel template id.
- `mesh` — block mesh/rod geometry, region, dimensions, and cells.
- `nuclearData` — state name plus zones with per-group cross sections, scattering matrix, spectra, inverse velocity, diffusion coefficient, integral flux, and delayed data. An optional `provenance` block records the OpenMC statepoint, model directory, and state name.
- `boundaryConditions` — patch, supported class, and optional fixed value.
- `run` — end time, time step, write control/interval, adaptive stepping, process count.
- `artifacts` — case directory, project file, log file.

`createDefaultOpenFOAMState()` returns the guided one-group slab with the foamForNuclear tutorial cross sections. `validateOpenFOAMState()` returns stable `openfoam.*` findings for an unknown solver/template, non-positive mesh or run values, mismatched group-vector lengths, duplicate patches, and unsupported boundary classes. The Python bridge validates the same project before a run.

`src/browser/openfoam-state-manager.ts` owns the active state, project path, dirty flag, and recent paths. It serializes `{ version, state }` through Theia `FileService` and validates before replacing the active project. Opening a project resets the live UI and reconnects it to a live job, if present. Results and Sweeps read saved records for the active path.

## Custom and existing cases

The project envelope accepts template states and two additive project kinds. A `custom` state stores structured flow, thermal, and optional solid layer inputs, some of which may be absent in a saved draft. An `external` state stores a case folder or marker reference. Save and open validate the document; the custom build and run paths validate complete inputs. The guided builder and NukeAI template authoring keep their existing state.

The `customCase` RPC probes tools, inspects a Gmsh mesh, builds and checks an authored case, reads external case metadata, samples patch or fluid–solid interface history, or prepares a FESTIM handoff. Node resolves the saved project or owned run ID and chooses derived artifact paths. Custom attempts use the existing managed run stream and isolated run store. A Gmsh mesh is copied into the attempt and referenced from its frozen input snapshot. Saved-run conservation reuses the same read-only interface and thermal-balance samples; it adds no solver launch.

### Boundary assignment

Gmsh inspection converts the input in a temporary case and returns named patches, verified face counts, and a source revision that includes coordinate units. An optional preview publishes a tagged polygon dataset in the project's build directory. The stable selection identity is the region and patch name. Integer tags index the current preview. Geometry signatures let a replacement mesh preserve unchanged assignments and flag changed or missing patches. The saved revision is checked again at Build. Older authored cases can still build with their stored patch names.

Studio owns the assignment form and project state. The native surface selector highlights tagged faces and calls Studio on a pick. The fluid–solid preview publishes both generated interface sides and their pairing after a checked Build. The role form treats generated boundaries as read-only.

### Remote custom attempts

The `remoteJob` RPC supports an explicit connection check, submit, status, cancel and exact-time fetch. The check receives the proposed profile, solver and process count directly. It returns the remote version and command availability without creating an attempt. For submit, Node creates an owned saved attempt before making a connection and records its original SSH host and launcher. Status and cancel use that pair and the saved attempt ID, so reconnecting requires no live frontend state. The remote profile lives alongside the IDE-local runtime settings. The portable project state carries the case and process count.

Python generates and checks the case locally, ships the generated case and a fixed worker over SSH, and stores remote output by attempt ID. The worker writes a bounded runtime file after sourcing the setup script; status replies expose its OpenFOAM version and distribution, and Node attaches that observation to the matching attempt without changing the frozen launch. Python bridge values stay explicitly `not-collected` for a remote job. `listRemoteCheckpoints` inspects the owned local case without contacting SSH and returns an empty inventory before the first download. It shares the transfer's validation of required restart fields for each region. Downloads validate staged fields and publish an exact checkpoint atomically. A complete local destination is reusable. A partial local destination yields an explicit conflict and retains its files. Batches re-read the inventory before and after each transfer and stop scheduling after the current write. A fetched write from a failed or cancelled job retains that outcome in Results. Continuation uses a new local run and its own snapshot.

External field inventory and export reuse the written-field RPC with the external case reference as source. The reader uses the original marker or a temporary read-only view of its folders. Results opens the FESTIM command via the neutral registry, passing the marker and exact written time. See [Python backends](python-backends.md).

### Custom readiness

`customEnvironment` reports the Python and sourced OpenFOAM runtime, fixed tool availability, and dependencies for the selected mesh. `fieldEnvironment` runs in the same unsourced Python path as saved frame export. The dashboard matches results to the current project and runtime, and derives gates for build, local run, local preparation for remote runs, and viewing written fields. Continuation uses the solver and rank count from the saved attempt record, with the input snapshot as a fallback for older attempts. The remote check follows the proposed host, launcher, solver, and rank count, while status, cancel, and retrieval follow the attempt's pinned target.

Readiness rows group requirements by Python package, OpenFOAM executable, reader, and remote target. A blocked row offers the settings action for its first actionable requirement and a scoped **Check again**; the remote row edits or tests the same saved profile without creating an attempt. A local runtime change clears the old probe and refreshes only the affected actions.

## Saved runs

The Dashboard sends `saveRun` on both streamed and blocking Run requests. The Node run store snapshots the submitted project into `<stem>.runs/<run-id>/input.json`, sets the snapshot's case directory to `case/`, and updates the versioned `run.json` atomically at completion. The unique directory isolates artifacts from retries and concurrent launches. Logs and artifact references in the record are relative to the run. The list operation resolves only existing paths owned by that directory and reports unreadable records independently.

Every attempt with a frozen runtime record carries `runtime` in `run.json`. The launch (solver, local/SSH/Slurm mode, process count, and applied toolchain selection) is written before the solver spawns and is never rewritten by a later preference or probe. Observations from the launching bridge or remote worker are merged separately; unavailable values stay explicit. `listSavedRuns` parses the optional version-1 record and ignores an invalid one with a warning, so older attempts and every replay, sweep, reconnect, and download path keep working. `compareOpenFOAMRuntime` produces the bounded Continue preview without launching. See [Runtime provenance](runtime-provenance.md).

`listSavedRuns` restores the records without a Python process. The Results selector loads the selected run's summary and opens its snapshot and log. `listRunFields` and `exportRunField` resolve the saved attempt on the backend and reject unfinished or unsupported runs. Field selectors use the exact written time directory ID. The backend validates that the returned file belongs to the attempt's `fields/` directory before using the standard opener. The older `exportRunTemperature` surface RPC is retained for existing callers. See [Python backends](python-backends.md) for discovery and export.

A saved attempt may carry an attempt-owned `display.json` with a display name and notes. `listSavedRuns` reads it beside `run.json`; `updateRunDisplay` validates the project and owned attempt, merges the current file, and publishes atomically. The input snapshot, case, and solver record stay immutable. Project state carries one optional `results.referenceRunId`; the Results view resolves it by exact attempt ID and falls back to the newest compatible attempt when the reference is missing. Results presents Overview, Fields, and Sampling views over one shared attempt, region, written time, and field selection, with the current case available as a separate option.

Finished attempts may also carry an optional versioned `evidence.json`. The backend writes it after the run record completes, deriving completion and convergence from the saved result and leaving field availability to Results, which owns the local inventory. `listSavedRuns` attaches a validated envelope; a missing, older, corrupt, oversized, or attempt-escaping file reads as absent, so older attempts keep deriving from `run.json`, residuals, and owned logs. `parseRunEvidence` validates the additive payload, and the attempt-relative reference checks reject absolute paths, drive letters, dot segments, and backslash paths.

**Run Review** is assembled in the browser from data already loaded: validation findings, the readiness probe scoped to the reviewed action, the retained build with its checkMesh log, runtime selections, run settings, and the current stream. Findings are grouped by setup, runtime, mesh, and solver and may carry one closed location: a Case field path, an owned log with a one-based line, a region and patch, or an attempt-relative artifact. The review records the input and runtime revisions it saw; an edit or a new probe marks it superseded and offers one fresh check. A healthy review adds no second Run action; a blocked review offers exactly one next action that maps to an existing control. Evidence and review flows never launch a process.

The selected saved attempt shows completion, convergence, conservation, and field availability as independent assessments. Completion follows the process status; convergence uses the latest initial residuals against the documented `1e-5` preset, or reports unavailable/not evaluated; field availability uses the local inventory. A succeeded process with failed conservation therefore stays explicit. [Run Review guide](../user/run-review.md)

Conservation is produced in the browser from the attempt's own measured balance. `openfoam-conservation-model.ts` converts `sampleInterface` rows for custom `chtMultiRegionFoam` attempts: it judges the latest common written interface sample from the backend's window of the 200 newest common writes, keeps the signed fluid-plus-solid imbalance, and applies `max(1 W, 0.5% of the larger absolute interface side)`. The evaluated window is that exact written time, and the terms are fluid interface heat and solid interface heat. For custom `buoyantPimpleFoam` attempts with thermal inputs, the model converts `sampleCase` rows: it judges the latest written row when that row carries a complete sensible heat residual, applies `max(1 W, 1% of net added heat)` to added heat plus wall heat minus outward sensible heat minus storage, and labels the evaluated window from the preceding heat row to that row; a later row without heat terms leaves the result unavailable rather than substituting an older balance. Missing balance terms stay on the evidence and produce `not evaluated`.

`openfoam-run-conservation.ts` reads those balances through a narrow `customCase` slice. It returns `unsupported` for other solvers, `not-ready` for running, stopped, cancelled, interrupted, failed, or undownloaded remote attempts, and `unavailable` for absent series, a single sample, relative or non-watt residuals, or a read failure; every non-available outcome carries a bounded reason. `createOpenFOAMRunConservationLoader` caches only usable outcomes (measured evidence or an unsupported solver) per project and attempt and deduplicates in-flight reads. Results refreshes the read when Overview loads or the selected attempt changes, discards a response whose attempt is no longer current, and passes the evidence to `deriveRunAssessments` as `conservation`. No conservation path starts or continues a solver.

The run viewer source assigns opaque references to the reviewed inventory of a single attempt. It groups cell fields only when their name, dimensions, component count, and units agree, and sends the exact written time and selected regions through `exportRunFrame`. An explicit Results selection also sets the initial time, quantity and visible region; sources without a selection keep the latest-write behavior. Node uses the same owned-run resolution and checks the returned VTK file against that attempt's `frames/` directory. The Visualizer owns time, visibility, and display controls. External case references continue to use the individual field picker.

Derived views extend that source with one bounded host-scoped overlay. `exportRunDerivedView` validates the exact write, source-field identity, and either an isovalue or an inlet patch/seed budget; the Python reader writes a PolyData `.vtp` under the attempt-owned `derived/` cache and returns the measured range, seed accounting, integration summary, and termination counts. Node rechecks the artifact path, VTP header, point/cell budgets, and cache identity. The shared `NativeFieldSeriesWidget` renders the overlay in the same scene and preserves camera, clip, region visibility, and ordinary playback. Studio's subclass owns the form and named-view descriptors; Results preferences store them additively and the outline restores one at its exact write. Read-only external cases keep ordinary playback.

Mesh inspection keeps a versioned `meshInspection` payload beside the checked mesh. The payload records build and input revision, the primary artifact fingerprint, and one row per exported region with its artifact reference/size/fingerprint, check state, owned log, per-array association/unit/finite count/bounds, exact histogram bins, Gmsh zones, and verified checker cell sets. Both regions of a supported fluid–solid build are exported (`mesh.vtk` and `mesh.solid.vtk`); older single-artifact records stay readable under their existing region. The dock only reads attempt-owned artifacts; `inspectMesh` revalidates the path and selection. A failed check still returns its owned logs and any independently readable evidence, and a partly failed build keeps the readable region. Checker membership is read from v2606 `cellSet` files and mapped through original OpenFOAM cell labels carried in the artifact; face and point sets stay unavailable. The dock uses a stable per-project viewer and a load revision so a delayed region or selection cannot repaint the current mesh. `openfoam-mesh-inspection-review.ts` hands Run Review a bounded build/region/fingerprint finding plus an optional verified set/count or log reference; the receiver rejects a changed fingerprint or membership count. Typed ranges remain labeled user selections rather than checker sets. [Mesh inspection guide](../user/mesh-inspection.md)

`readRunHistory` pages one owned attempt log through `openfoam-run-history-store.ts`. The reader resolves the attempt from the project run store, validates the log path, enforces byte, line, total-size, and series caps, and returns typed residual, Courant, and step samples with coverage and a byte cursor. The parser keeps the first initial residual per equation per time step as the default series and exposes final residuals separately, preserves exact write labels as identity, and distinguishes guided seconds from OFFBEAT hours. A missing, truncated, or still-growing log reports explicit coverage instead of assuming the last page is complete. The dockable monitor consumes the same samples for live and saved attempts, overlays only compatible axes and units, and links a selected written sample to the existing Visualizer frame. `openfoam-results-outline` builds a filterable tree from owned attempts, field inventories, saved samples, and the stored comparison; row selection never changes region visibility. [Run monitor guide](../user/run-monitor.md)

The shared field-series viewer can arm point or plane placement for one explicitly selected region. A pick reports the displayed frame's exact write, quantity, region, and position in metres. Studio supplies the axis-snapped plane normal before Visualizer places or offsets the plane. The dashboard scopes the placement callback to the current project, attempt, and request. Studio owns the unsaved Sampling draft, validation, and persistence.

The Results comparison verifies both saved inventories before opening the two field-series panes. `exportRunFrame` supplies an `orderedMeshId` from native point data and exported topology when the original cell values can be verified and exported as doubles. Visualizer enables **Show difference** for one unambiguous write, equal regions and quantities, equal ordered mesh IDs, and matching explicit vector components. The derived array is viewport-only with a zero-centered range. A selection change restores the ordinary field view. `results.comparison` stores one pair of attempt IDs and both exact selections with versioned Visualizer views. Restoring validates those selections and applies the saved camera and display settings after the matching frame loads.

Authored project state optionally carries `sampling` definitions with stable IDs, unique names, region IDs, coordinate units, position, and the cell field's name, dimensions, component count, and units. A cut plane also stores its normal. Saving a definition keeps the active Results attempt and field selection. `sampleRun` reads one definition from the selected attempt. Point history can use the same definition on a second attempt and calculate differences at exact common physical times. Cut-plane playback restricts the run viewer to the chosen region and field. `measureSurfaceHistory` reads a cut plane or named patch across local writes within one owned attempt. Node resolves all measurement exports under the attempt's `samples/` directory. [Sampling backend contracts](python-backends.md#saved-point-probes-and-cut-planes)

The CAD command `nuke.openfoam.importRegionalMesh` accepts a native `.msh` path, saved CAD document path, and coordinate units. Studio creates an unsaved fluid–solid draft and preserves the producer path and units. `inspectGmsh` first returns the named group catalog. After selection it returns fluid exterior patches and the paired regional inventory. A build checks the saved mesh revision against the input before writing solver dictionaries. The run store freezes the source mesh together with the input snapshot.

`summarizeRunModel` measures supported saved FFTF and OFFBEAT cases read-only. It uses the same run ownership and Python reader checks as field export. Node supplies the FFTF wedge angle and power from the immutable input snapshot. The Results comparison loads the selected attempt and one same-template reference independently and computes deltas from available metrics. A missing measurement leaves the solver result and other metrics accessible.

### Attempt filters and input comparison

Results filters the saved attempt inventory in the frontend and keeps the active selection when filters change. `compareRunInputs` resolves both IDs within one project and compares bounded solver, mesh, boundary, thermal, and time-control settings from the two owned snapshots. Display metadata and generated artifacts are outside this diff.

### Verification study storage

A custom verification study stores up to five distinct quantities at one exact write in `verification.json`. The original single-measurement shape remains readable. For each quantity, verified values are compared in compatible units and component counts against the finest available measured variant. An optional absolute tolerance applies to each component. The v2 JSON report lists measurements, verdicts, findings, methods, and owned input snapshots. Studio resolves verification links through the saved attempt and its exact field inventory.

The channel benchmark is a versioned definition rather than a hidden test: it records the analytic plane Poiseuille reference, kinematic-pressure convention, viscosity, wall spacing, steady window, developed section, tolerances, assumptions, and limitations. The evaluator accepts a saved-attempt measurement of profile, section flow, and pressure gradient, returns reference-versus-measured rows with absolute and relative error, and reports `unavailable` with a reason when the units, geometry, or required data do not match. It never claims a solver run succeeded.

Spatial mesh-refinement sweeps may add a three-grid GCI analysis. The pure evaluator orders the three realized grid sizes, computes refinement ratios, the observed order by fixed-point Richardson iteration, the extrapolated value, fine and medium uncertainties with a 1.25 safety factor, and the asymptotic-range ratio. It requires three distinct successful variants, one common verified write, compatible units/sampling/geometry/settings, realized cell counts, and a fixed or explicitly justified time step. Flat, oscillatory, divergent, unequal-ratio, duplicate-resolution, near-zero, and anisotropic or regional families return a bounded reason while retaining the raw values. Absolute-tolerance verification remains available independently. [Benchmark and report guide](../user/benchmarks.md)

`writeEngineeringReport` freezes one checked payload into `engineering-report.html` and `engineering-report.json` inside the owning attempt or sweep directory, using atomic per-file renames with private permissions. The HTML is self-contained: inline styles and SVG, no scripts, network requests, credentials, or operator-local absolute paths. Project names, comments, and log excerpts are escaped as data. The JSON carries the same evidence. A re-export replaces the pair; a missing chart, benchmark, or field is recorded as a named gap instead of being invented.

The independent thermal benchmark uses the additive custom-state `thermalBenchmark` selector. `build_thermal_benchmark_case` writes a dedicated serial `chtMultiRegionFoam` fixture with two solid layers, fixed outer temperatures, adiabatic sides, and one paired interface; it is separate from the fluid–solid channel builder. `measureThermalBenchmark` reads cell-centre temperatures, paired interface values, and wall heat flux at one exact write, with an optional earlier inventory write. `openfoam-thermal-benchmark.ts` applies the frozen series-resistance reference and tolerances; `openfoam-thermal-budget.ts` builds typed boundary, paired interface, source, and storage terms with explicit counted/context flags and named gaps. The same evaluator feeds the cards and the HTML/JSON report sections. [Thermal validation guide](../user/thermal-validation.md)

`openfoam-thermal-integration.ts` adds the distinct integrated joule budget. `measureHeatBudget` with `includeHeatSeries` returns the two exact endpoint writes, every per-term signed power history, declared-zero bases, per-term sample/cadence coverage, and endpoint inventories. The evaluator applies a documented maximum step, rejects missing endpoints, conflicting duplicates, non-finite values, unknown units, foreign regions, and incomplete regional inventories, and reports coverage separately from the residual verdict. A whole-case budget excludes internal transfer only after a paired-interface consistency check. `openfoam-transient-slab.ts` holds the independent first-mode slab reference and the real-solver evidence lives in `tests/fixtures/thermal-conduction/transient-slab-v2606.json`. The Results panel handoff is `widgets/openfoam-thermal-energy-budget.tsx` with its pure model; the dashboard still owns wiring, report projection, and AI evidence.

Editable copies are an additive `editableCopy` ownership record on an external project. `openfoam-case-copy.ts` enumerates a bounded `system/`, `constant/`, and `0/` input set plus local includes, hashes the manifest, stages under the destination parent, rechecks source/destination ownership, and publishes the case then the project file. `openfoam-case-edit.ts` tokenizes one textual `system/controlDict`, rejects unresolved top-level includes, binds a preview to the copy revision, file hash, and per-entry spans for direct numeric entries (≤64 per change; legacy single-`endTime` requests still work), atomically applies after rechecking them, and retains one private previous revision. The source case is never written. [Editable copies guide](../user/editable-copies.md)

## Templates

`ffn_service.py` declares six buildable templates and three reference-only cards:

- `slab-1d-1g` — guided one-group diffusion slab.
- `2d-fftf` — fixed reduced 2D wedge core with five named radial zones, one-group diffusion, and sodium one-phase thermal hydraulics.
- `3d-small-esfr` — fixed reduced sector core with five named radial zones, tutorial one-group reference cross sections, and sodium one-phase thermal hydraulics; axial zones, control-rod motion, perturbed states, and thermo-mechanical expansion are omitted.
- `msr` — fixed reduced wedge sector with four named radial bands, tutorial six-group liquid-fuel reference cross sections with precursor drift, and Boussinesq molten-salt thermal hydraulics; the closed loop, pump momentum source, perturbed states, and porousKEpsilon turbulence are omitted.
- `htgr` — fixed reduced HTR-10 pebble-bed sector with two named radial bands, representative one-group cross sections, the steady-state pebble/TRISO power model, and constant-property helium thermal hydraulics; the Gmsh pebble mesh, Serpent pebble-wise mappings, defueling chute, perfect-gas helium properties, and porousKEpsilon turbulence are omitted.
- `generic-pwr` — fixed 2D r-z OFFBEAT fuel rod with UO2/MOX, Zircaloy/SiC, ramp/constant power history, Lassmann/FBR burnup, and SCIANTIX fission-gas release.

Each buildable descriptor carries `parameters` (key, label, kind, defaults, bounds, options, description), which the browser uses to render the fixed parameter form and build the `buildCase` request. Reference-only descriptors carry a `limitations` reason and no Build action. No template accepts raw dictionaries, shell commands, or arbitrary solver input.

## Process lifecycle

- The backend spawns the bridge with `detached` process groups on POSIX so cancellation and timeouts can kill solver children.
- The local run timeout comes from the User-scope `openfoamStudio.runTimeoutSeconds` preference (default 3600 s, maximum 604800 s); the backend revalidates and caps the value and strips it from the bridge payload. Saved sweeps freeze the timeout resolved at plan creation.
- `onStop` kills every tracked blocking and streaming process group and clears temporary request files.
- stdout is capped at 1 MB for blocking calls; streaming jobs use per-line caps and a bounded event ring.

## OpenFOAM source script

The selected source script comes from the project's local runtime profile or the `openfoamStudio.bashrc` preference. When set, the Node service spawns the bridge through `/bin/bash -lc 'bashrc="$1"; shift; bridge=("$@"); set --; source "$bashrc"; exec "${bridge[@]}"'` with the script and interpreter as separate argv entries, so spaces and shell metacharacters in the path are never interpolated. The bridge args are cleared before sourcing because OpenFOAM's `etc/bashrc` reads the caller's positional parameters; leaking them can stall the environment setup. The wrapper applies to blocking calls and streamed runs alike; the interpreter directory still leads `PATH` for the selected environment.

The service validates the path before spawning. A missing path, a directory, or an empty file returns an `openfoam.invalid-bashrc` finding in the operation's normal failure envelope; `checkEnvironment` also reports `missing: ['OpenFOAM source script']`. An empty preference keeps the inherited IDE environment, and Windows reports the preference as unsupported instead of starting a shell.

## Path policy

- `buildCase` resolves `outputDirectory` against `workingDirectory` (or the process directory) and refuses an output outside the workspace root when one is supplied.
- The project name is restricted to letters, digits, dots, underscores, and dashes.
- `runCase`/`runCaseStream` resolve the project path, read the state, validate it, and use the recorded case directory when present.
- `summarizeResults` resolves the case directory and defaults the log to the solver's log name.
- `previewOpenMcNuclearData` and `applyOpenMcNuclearData` resolve the project, statepoint, and model paths against `workingDirectory`. The preview writes nothing; the apply writes only `<stem>.openmc.nuke-openfoam` beside the original and never touches the original project.
- `discoverOpenMcDomains` reads model XML or a statepoint summary without writing.

The bridge never accepts a shell command, a raw dictionary, or an interpreter path from the project file.

## NukeAI context and capabilities

`OpenFOAMUiContextService` is the one bounded channel between the dashboard and NukeAI. The dashboard publishes a whole snapshot from `refresh()` and synchronously at the start of `onAfterShow`, before the template catalog load, so a command that opens the dashboard and immediately resolves its prompt actions sees a visible dashboard. `onBeforeHide`, `onAfterHide`, and `dispose` publish `{ dashboardVisible: false }`, and the service drops an equal snapshot without firing a change.

The published snapshot carries the active tab id/label, project file, template id, dirty flag, environment readiness and missing labels, validation counts, run lifecycle, and a run summary with phase, finite k-eff/power, residual count, start time, and a trailing log. Values are trimmed, control characters are stripped, paths/tab keys are capped, the missing list is deduplicated, and the log tail keeps only its bounded trailing slice. File contents, full project states, cross-section vectors, and unbounded logs never enter the service.

`OpenFOAMContextContribution` returns `{}` while the dashboard is hidden, which makes every OpenFOAM prompt action and capability precondition fail closed. While visible it publishes `activeExtension: 'openfoam-studio'`, the active tab, run state, and validation summary, and adds `activeDocument: { kind: 'nuke-openfoam', path, dirty }` only for a saved project; an unsaved project keeps the other fields but omits the document because the neutral shape requires a path. State, path, dirty, and UI changes all fire `onDidChangeContext`.

`src/browser/capabilities/openfoam-capabilities.ts` registers the read capabilities `nuke.openfoam.summarizeCase`, `validateCase`, `getEnvironmentStatus`, `getRunStatus`, `explainRun`, `diagnoseRun`, `readReview`, `readStudy`, `readEngineeringEvidence`, `readSweep`, `previewRunPlan`, and `previewViewRecipe`, plus the authoring capabilities `previewTemplateParameters`, `applyTemplateParameters`, `createProject`, and `previewReadinessFixes`. Read capabilities never write and never start a probe, build, run, or OpenMC transport. Parameter preview stores a bounded proposal and returns a before/after change set plus validation findings; apply accepts only the proposal id, rejects a stale preview, marks the project dirty, and registers a one-shot scoped undo. Create resolves a buildable template, creates an unsaved project, registers a one-shot undo, and never builds or runs it. Review, study, view, and engineering evidence is captured into `OpenFOAMEvidenceContext` with project and revision scope; tools read only a captured id, return bounded data, and never apply a run plan or view selection. Expired, forged, stale, or foreign ids fail with a stable `openfoam.evidence-*` finding.

`src/browser/capabilities/openfoam-prompt-actions.ts` declares thirteen actions: twelve for the header menu (summarize, validate, explain, diagnose, edit parameters, create project, explain finding, review run, prepare view, explain study, explain sweep, fix readiness) plus one contextual action. Eight header actions are baseline (summarize, validate, explain, diagnose, edit parameters, create project, explain sweep, fix readiness); the four evidence-bound header actions (explain finding, review run, prepare view, explain study) stay hidden until the dashboard captures the matching review, study, or saved-view evidence. The edit-parameters action is retitled **Edit custom case parameters with AI** for a custom draft and hidden for an external case. Actions carry their read-only capability and context preconditions and no executable `capability` or `command` target. The contextual **Explain this evidence** action is registered separately: it is excluded from the header menu and is dispatched only by the selected mesh or thermal row. `OpenFOAMAiAskService` resolves the menu actions against the bounded context and the enabled capability set; the dashboard header `NukeAskAiMenu` and the Nuke Tools Validate/Explain/Diagnose commands execute only the neutral `NUKE_AI_PROMPT_COMMAND`, so a prompt action cannot bypass the preview/confirmation tools. Without NukeAI the resolved list is empty and every control renders nothing.

### Engineering evidence links

`openfoam-engineering-evidence.ts` owns the capture inputs, the shared resolver, and the provider-safe payload shapes for mesh findings and thermal terms or gaps. `meshEngineeringEvidenceInput` reuses the Run Review handoff so a cell set is attached only when it verifies on the same build, region, fingerprint, and count; otherwise the capture keeps the owned log reference and no membership. `thermalEnergyEngineeringEvidenceInput` and `thermalBudgetEngineeringEvidenceInput` read evaluator-owned term states, coverage, and verdicts without recomputing physics.

`OpenFOAMEngineeringEvidenceResolver` is used by both `readEngineeringEvidence` and the user-activated **Open evidence** control. It re-reads `inspectMesh` for the active saved project or the owned attempt through `listSavedRuns`, then checks the build identity, region fingerprint, verified membership count, attempt revision, retained exact writes, and recorded evidence writes. Capability payloads carry a redacted portable view: absolute paths, URLs, account names, and credential-like strings are replaced, and full logs or field arrays never enter the payload. The exact `OpenFOAMMeshEngineeringDestination` or `OpenFOAMThermalEngineeringDestination` stays local to the user's open action. The presentational row control is `widgets/openfoam-engineering-evidence-actions.tsx`; the dashboard supplies the selected label, resolved action, capture callback, and open callback.

Custom drafts use the standard draft and build validators. The existing parameter preview and apply tools also accept declared numeric custom settings, explicit patch roles, and a new unsaved blank draft. A draft proposal leaves omitted inputs unset. Validation artifacts carry opaque session links to checklist paths scoped to the active project. Selecting a link opens Case and focuses the field or its group. Results actions capture an in-memory evidence ID scoped to the project, attempt, and displayed measurement. The run tools resolve that ID against the saved inventory, return bounded measured data, and link owned artifacts. When no evidence ID is supplied, the tools read the current or latest run as before.

A capability that replaces or edits the active state calls `OpenFOAMUiContextService.requestSessionReset()`. The dashboard subscribes once in `init()` and clears its build, run, result, and sweep surfaces through `resetProjectScopedState()`, so a stale case never stays on screen after an AI write.

The boundary is structural: no capability or prompt action authors raw OpenFOAM dictionaries or files, runs a shell command, accepts arbitrary solver input, starts or cancels a solver, or runs OpenMC transport. The bridge sources the configured OpenFOAM runtime script.

## Frontend boundary

The package declares `lib/browser/openfoam-studio-frontend-module` as its frontend entry. The dashboard consumes the protocol symbols above and must not import the Python service or the Node implementation directly. The Case, Materials & Nuclear Data, Run, Results, and Sweeps tabs share the same result shapes so the UI can render findings consistently.

The header owns project identity, environment readiness, project stats, and the icon-only New/Open/Save/Recent actions, plus the Ask AI menu resolved from the dashboard context. A dirty project discard uses the shared Theia `ConfirmDialog`. While the dashboard is shown it claims Nuke Core status-bar visibility so the selected Python environment stays click-to-switch. OpenFOAM Studio also owns a separate toolchain status-bar item (`openfoam-studio.toolchain`) that reads the same `OpenFOAMToolchainStatusService` snapshot as the Case environment card and labels it `OpenFOAM: Ready`, `OpenFOAM: Missing <component>`, or `OpenFOAM: Not checked`. The item exists only while the dashboard is visible; clicking it runs `nuke.openfoam.reviewEnvironment`, which reveals the Case environment card and focuses the first non-ready row. `nuke.openfoam.checkEnvironment` re-probes from the dashboard, and Nuke Tools exposes the same command under **OpenFOAM Studio → Environment**. Transient dashboard outcomes (saved/opened/built/finished/failed) are reported through Theia `MessageService` notifications in the widget's `statusMessage` setter, not as inline dashboard boxes; docked sub-panels keep their own panel-local notices.

Before a project exists, the dashboard renders the landing page instead of the tab bar: a **No OpenFOAM project** empty state with New project (blank draft or template picker), Open project or case, and Create with AI, followed by the Starter templates gallery and the collapsed reference library. The header Environment stat reveals the inline environment card on the landing page without creating a project. Creating or opening a project switches to the tab workbench. The header **New project** button opens the modal template picker from an active project. The Case tab renders the dismissible guide for guided cases. The custom editor groups the shared build findings by pane and uses the same field paths for checklist navigation and NukeAI links. The guide calls the existing environment, save, and build or run navigation handlers. The landing page offers **Create with AI** when NukeAI resolves the create-project prompt action.

The Run tab owns the Run Review, readiness checklist, streamed log, cancel control, and session history. The Results tab owns the attempt outcomes, metrics, residual/history charts, artifacts, benchmark card, engineering report, and the Markdown report. The Sweeps tab lists saved plans, starts or retries variants, and owns the GCI panel. The dockable monitor and outline are separate Theia widgets registered by the frontend module; the dashboard opens them through the `nuke.openfoam.openRunMonitor` and `nuke.openfoam.openResultsOutline` commands.

`createSweep` stores a versioned `plan.json` under `<stem>.runs/.sweeps/<id>/` with the base inputs, timestamp, parameter, ordered values, and the resolved per-variant `timeoutSeconds` frozen at creation. The backend validates the template, range, and maximum of five values. Each variant applies one override to a copy of the saved inputs and routes through the ordinary streamed solver and run store. The attempt record includes the sweep ID, variant index, and attempt number. An atomic directory rename publishes the snapshot and record together and prevents competing starts from claiming the same attempt.

`listSweeps` derives current status, previous attempts, and the first reported successful k-eff from run records. `startSweepVariant` checks the next incomplete index and requires the previous run ID for a retry. The frontend advances after each successful variant and can recover state from disk when reopened. `cancelRun` targets the active variant's streaming job. `exportSweep` writes `comparison.csv` or versioned `comparison.json` inside the plan directory with paths relative to that export.

The OpenMC handoff dialog lives in `src/browser/widgets/openfoam-openmc-handoff-dialog.tsx`; its pure form model owns validation, request building, preview/apply gating, range formatting, and the patched project name. The dialog is a renderer: Preview calls `previewOpenMcNuclearData`, Apply calls `applyOpenMcNuclearData`, Auto-detect calls `discoverOpenMcDomains`, and a successful apply hands the returned state and patched path back to the dashboard. The dialog never exposes raw dictionaries or shell fields.

See [Python Backends](python-backends.md) for the request/result contract and [Testing](testing.md) for the verification commands.

### Engineering evidence for saved attempts

`readRunEngineeringInputs` resolves an owned attempt and returns a bounded projection of its
frozen inputs plus available `checkMesh` evidence. Results uses this projection for benchmarks,
reports, and the heated balance’s patch names. Checkpoint downloads invalidate the attempt’s
cached balance. Sweep measurements associate the measured run with its fixed time step, mesh
geometry, solver-settings fingerprint, and a realized count from its retained mesh logs.

`listRunFields` includes readable patch names on each saved region. The Results outline uses
`exportRunPatchSurface` to export the selected patch at an exact write inside that attempt’s
field directory. Region visibility is applied to its existing native field-series viewer.

The NukeAI link opener revalidates the proposal revision and carries the typed selection through
to the normal Studio controls. Run proposals are read-only. View recipes verify exact artifacts
before opening the viewer or a saved sampling definition.
