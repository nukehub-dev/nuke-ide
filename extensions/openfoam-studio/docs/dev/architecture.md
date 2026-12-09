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
- The frontend-facing `FfnFinding` alias of the schema finding.

The public methods are:

| Method                     | Result                           |
| -------------------------- | -------------------------------- |
| `checkEnvironment`         | `FfnEnvironmentStatus`           |
| `listSolvers`              | `ListFfnSolversResult`           |
| `listTutorials`            | `ListFfnTutorialsResult`         |
| `buildCase`                | `BuildFfnCaseResult`             |
| `runCase`                  | `RunFfnCaseResult`               |
| `runCaseStream`            | `RunFfnStreamStartResult`        |
| `runCaseStreamEvents`      | `RunFfnStreamEventsResult`       |
| `cancelRun`                | `CancelFfnRunResult`             |
| `summarizeResults`         | `SummarizeFfnResultsResult`      |
| `discoverOpenMcDomains`    | `DiscoverFfnOpenMcDomainsResult` |
| `previewOpenMcNuclearData` | `FfnOpenMcPreviewResult`         |
| `applyOpenMcNuclearData`   | `FfnOpenMcApplyResult`           |

Custom case operations include a `previewHeating` call that accepts a separate Python interpreter for OpenMC. For tetrahedral mapping the request carries a checked VTK mesh export owned by the saved project and writes a derived heating preview in the same build folder. The frontend applies the returned power grid to the draft after user selection. `prepareFestim` returns the active attempt ID, exact time directory, mesh checksum and optional heating tally metadata with its case marker. A continuation carries a saved run ID, an exact time-directory name and a later end time. Node stages fresh copies of the selected time, initial fields, mesh and case dictionaries. The new run record stores the continuation point.

Every method returns a result object with `success`, `findings`, and an optional `error`; missing scripts or interpreters are reported before a process is spawned. `runCaseStream`, `runCaseStreamEvents`, and `cancelRun` are optional interface methods so a browser bundle can degrade to blocking `runCase` when an older backend lacks them.

## Streaming jobs

- Python `--stream` writes one compact NDJSON event per line: `start`, `progress`, `log`, `done`, `error`.
- Events carry a bounded phase, time, dt, k-eff, power, residual, log line, message, and terminal result.
- `SolverLogFollower` tails `log.GeN-Foam`/`log.offbeat` incrementally, caps bytes/lines per poll, and strips malformed scalar tokens.
- Node assigns monotonic sequence numbers, keeps at most 2000 events per job, returns at most 500 per poll, and prunes finished jobs.
- `cancelRun` marks the job cancelled and signals the process group; the terminal poll reports `cancelled`.
- The dashboard polls every 600 ms, retries transient failures, and stops/cancels after three consecutive failures.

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

`src/browser/openfoam-state-manager.ts` owns the active state, project path, dirty flag, and recent paths. It serializes `{ version, state }` through Theia `FileService` and validates before replacing the active project. Opening a project resets the live UI. Results and Sweeps then read saved records for the active path.

## Custom and existing cases

The project envelope accepts template states and two additive project kinds. A `custom` state stores structured flow, thermal, and optional solid layer inputs, some of which may be absent in a saved draft. An `external` state stores a case folder or marker reference. Save and open validate the document; the custom build and run paths validate complete inputs. The guided builder and NukeAI template authoring keep their existing state.

The `customCase` RPC probes tools, inspects a Gmsh mesh, builds and checks an authored case, reads external case metadata, samples patch or fluid–solid interface history, or prepares a FESTIM handoff. Node resolves the saved project or owned run ID and chooses derived artifact paths. Custom attempts use the existing managed run stream and isolated run store. A Gmsh mesh is copied into the attempt and referenced from its frozen input snapshot.

### Boundary assignment

Gmsh inspection converts the input in a temporary case and returns named patches, verified face counts, and a source revision that includes coordinate units. An optional preview publishes a tagged polygon dataset in the project's build directory. The stable selection identity is the region and patch name. Integer tags index the current preview. Geometry signatures let a replacement mesh preserve unchanged assignments and flag changed or missing patches. The saved revision is checked again at Build. Older authored cases can still build with their stored patch names.

Studio owns the assignment form and project state. The native surface selector highlights tagged faces and calls Studio on a pick. The fluid–solid preview publishes both generated interface sides and their pairing after a checked Build. The role form treats generated boundaries as read-only.

### Remote custom attempts

The `remoteJob` RPC supports an explicit connection check, submit, status, cancel and exact-time fetch. The check receives the proposed profile, solver and process count directly. It returns the remote version and command availability without creating an attempt. For submit, Node creates an owned saved attempt before making a connection and records its original SSH host and launcher. Status and cancel use that pair and the saved attempt ID, so reconnecting requires no live frontend state. The remote profile lives alongside the IDE-local runtime settings. The portable project state carries the case and process count.

Python generates and checks the case locally, ships the generated case and a fixed worker over SSH, and stores remote output by attempt ID. Downloads validate staged fields before publishing a checkpoint in the saved case. A fetched write from a failed or cancelled job retains that outcome in Results. Continuation uses a new local run and its own snapshot. Batches reuse the same single-write transfer sequentially, re-read the local inventory before and after each write, skip local destinations, keep completed writes after a failure, and stop scheduling after the current transfer without cancelling the remote job.

External field inventory and export reuse the written-field RPC with the external case reference as source. The reader uses the original marker or a temporary read-only view of its folders. Results opens the FESTIM command via the neutral registry, passing the marker and exact written time. See [Python backends](python-backends.md).

### Custom readiness

`customEnvironment` reports the Python and sourced OpenFOAM runtime, fixed tool availability, and dependencies for the selected mesh. `fieldEnvironment` runs in the same unsourced Python path as saved frame export. The dashboard matches results to the current project and runtime, and derives gates for build, local run, local preparation for remote runs, and viewing written fields. Continuation uses the solver and rank count from the saved attempt record, with the input snapshot as a fallback for older attempts. The remote check follows the proposed host, launcher, solver, and rank count, while status, cancel, and retrieval follow the attempt's pinned target.

Readiness rows group requirements by Python package, OpenFOAM executable, reader, and remote target. A blocked row offers the settings action for its first actionable requirement and a scoped **Check again**; the remote row edits or tests the same saved profile without creating an attempt. A local runtime change clears the old probe and refreshes only the affected actions.

## Saved runs

The Dashboard sends `saveRun` on both streamed and blocking Run requests. The Node run store snapshots the submitted project into `<stem>.runs/<run-id>/input.json`, sets the snapshot's case directory to `case/`, and updates the versioned `run.json` atomically at completion. The unique directory isolates artifacts from retries and concurrent launches. Logs and artifact references in the record are relative to the run. The list operation resolves only existing paths owned by that directory and reports unreadable records independently.

`listSavedRuns` restores the records without a Python process. The Results selector loads the selected run's summary and opens its snapshot and log. `listRunFields` and `exportRunField` resolve the saved attempt on the backend and reject unfinished or unsupported runs. Field selectors use the exact written time directory ID. The backend validates that the returned file belongs to the attempt's `fields/` directory before using the standard opener. The older `exportRunTemperature` surface RPC is retained for existing callers. See [Python backends](python-backends.md) for discovery and export.

A saved attempt may carry an attempt-owned `display.json` with a display name and notes. `listSavedRuns` reads it beside `run.json`; `updateRunDisplay` validates the project and owned attempt, merges the current file, and publishes atomically. The input snapshot, case, and solver record stay immutable. Project state carries one optional `results.referenceRunId`; the Results view resolves it by exact attempt ID and falls back to the newest compatible attempt when the reference is missing. Results presents Overview, Fields, and Sampling views over one shared attempt, region, written time, and field selection, with the current case available as a separate option.

The run viewer source assigns opaque references to the reviewed inventory of a single attempt. It groups cell fields only when their name, dimensions, component count, and units agree, and sends the exact written time and selected regions through `exportRunFrame`. An explicit Results selection also sets the initial time, quantity and visible region; sources without a selection keep the latest-write behavior. Node uses the same owned-run resolution and checks the returned VTK file against that attempt's `frames/` directory. The Visualizer owns time, visibility, and display controls. External case references continue to use the individual field picker.

The shared field-series viewer can arm point or plane placement for one explicitly selected region. A pick reports the current written time, quantity, region, rendered position in metres, and plane normal; Studio disables warp before placement and turns the pick into an unsaved Sampling draft. Studio owns naming, validation, units, and persistence, so a cancelled or stale pick never edits a saved definition or a different project.

The Results comparison verifies both saved inventories before opening the two field-series panes. `exportRunFrame` provides an optional `orderedMeshId` from the exported VTK point coordinates, connectivity and types in cell order. Visualizer checks it together with the visible region set and physical time, while displaying the original fields side by side. A **Show difference** action subtracts the reference array from the current one only when both panes share one unambiguous write, region set, quantity, and ordered mesh identity. The derived array is viewport-only with a zero-centered range; either original pane stays inspectable, and any time, region, or quantity change restores it.

Authored project state optionally carries `sampling` definitions with stable IDs, unique names, region IDs, coordinate units, position, and the cell field's name, dimensions, component count, and units. A cut plane also stores its normal. Saving a definition keeps the active Results attempt and field selection. Results sends one definition and the selected attempt through `sampleRun`. Point history can use the same definition on a second attempt, with differences calculated at exact common physical times. Cut-plane playback uses the run viewer source restricted to that region and field. Node resolves exports under the attempt's `samples/` directory. See [Python backends](python-backends.md#saved-point-probes-and-cut-planes).

The CAD command `nuke.openfoam.importRegionalMesh` accepts a native `.msh` path, saved CAD document path, and coordinate units. Studio creates an unsaved fluid–solid draft and preserves the producer path and units. `inspectGmsh` first returns the named group catalog. After selection it returns fluid exterior patches and the paired regional inventory. A build checks the saved mesh revision against the input before writing solver dictionaries. The run store freezes the source mesh together with the input snapshot.

`summarizeRunModel` measures supported saved FFTF and OFFBEAT cases read-only. It uses the same run ownership and Python reader checks as field export. Node supplies the FFTF wedge angle and power from the immutable input snapshot. The Results comparison loads the selected attempt and one same-template reference independently and computes deltas from available metrics. A missing measurement leaves the solver result and other metrics accessible.

## Templates

`ffn_service.py` declares three buildable templates and six reference-only cards:

- `slab-1d-1g` — guided one-group diffusion slab.
- `2d-fftf` — fixed reduced 2D wedge core with five named radial zones, one-group diffusion, and sodium one-phase thermal hydraulics.
- `generic-pwr` — fixed 2D r-z OFFBEAT fuel rod with UO2/MOX, Zircaloy/SiC, ramp/constant power history, Lassmann/FBR burnup, and SCIANTIX fission-gas release.

Each buildable descriptor carries `parameters` (key, label, kind, defaults, bounds, options, description), which the browser uses to render the fixed parameter form and build the `buildCase` request. Reference-only descriptors carry a `limitations` reason and no Build action. No template accepts raw dictionaries, shell commands, or arbitrary solver input.

## Process lifecycle

- The backend spawns the bridge with `detached` process groups on POSIX so cancellation and timeouts can kill solver children.
- The default timeout is one hour.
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

`src/browser/capabilities/openfoam-capabilities.ts` registers the read capabilities `nuke.openfoam.summarizeCase`, `validateCase`, `getEnvironmentStatus`, `getRunStatus`, `explainRun`, and `diagnoseRun`, plus the authoring capabilities `previewTemplateParameters`, `applyTemplateParameters`, and `createProject`. Read capabilities never write and never start a probe, build, run, or OpenMC transport. Parameter preview stores a bounded proposal and returns a before/after change set plus validation findings; apply accepts only the proposal id, rejects a stale preview, marks the project dirty, and registers a one-shot scoped undo. Create resolves a buildable template, creates an unsaved project, registers a one-shot undo, and never builds or runs it.

`src/browser/capabilities/openfoam-prompt-actions.ts` declares the six actions in the header menu (summarize, validate, explain, diagnose, edit parameters, create project) with their read-only capability and context preconditions and no executable `capability` or `command` target. `OpenFOAMAiAskService` resolves them against the bounded context and the enabled capability set; the dashboard header `NukeAskAiMenu` and the Nuke Tools Validate/Explain/Diagnose commands execute only the neutral `NUKE_AI_PROMPT_COMMAND`, so a prompt action cannot bypass the preview/confirmation tools. Without NukeAI the resolved list is empty and every control renders nothing.

A capability that replaces or edits the active state calls `OpenFOAMUiContextService.requestSessionReset()`. The dashboard subscribes once in `init()` and clears its build, run, result, and sweep surfaces through `resetProjectScopedState()`, so a stale case never stays on screen after an AI write.

The boundary is structural: no capability or prompt action authors raw OpenFOAM dictionaries or files, runs a shell command, accepts arbitrary solver input, starts or cancels a solver, or runs OpenMC transport. The bridge sources the configured OpenFOAM runtime script.

## Frontend boundary

The package declares `lib/browser/openfoam-studio-frontend-module` as its frontend entry. The dashboard consumes the protocol symbols above and must not import the Python service or the Node implementation directly. The Case, Materials & Nuclear Data, Run, Results, and Sweeps tabs share the same result shapes so the UI can render findings consistently.

The header owns project identity, environment readiness, project stats, and the icon-only New/Open/Save/Recent actions, plus the Ask AI menu resolved from the dashboard context. A dirty project discard uses the shared Theia `ConfirmDialog`. While the dashboard is shown it claims Nuke Core status-bar visibility so the selected Python environment stays click-to-switch. OpenFOAM Studio also owns a separate toolchain status-bar item (`openfoam-studio.toolchain`) that reads the same `OpenFOAMToolchainStatusService` snapshot as the Case environment card and labels it `OpenFOAM: Ready`, `OpenFOAM: Missing <component>`, or `OpenFOAM: Not checked`. The item exists only while the dashboard is visible; clicking it runs `nuke.openfoam.reviewEnvironment`, which reveals the Case environment card and focuses the first non-ready row. `nuke.openfoam.checkEnvironment` re-probes from the dashboard, and Nuke Tools exposes the same command under **OpenFOAM Studio → Environment**.

Before a project exists, the dashboard renders the landing page instead of the tab bar: a **No OpenFOAM project** empty state with Browse templates, Open project, and Create with AI, followed by the Starter templates gallery and the collapsed reference library. The header Environment stat reveals the inline environment card on the landing page without creating a project. Creating or opening a project switches to the tab workbench. The header **New project** button opens the modal template picker from an active project. The Case tab renders the dismissible guide, environment checklist, and active guided or descriptor-driven form. The guide calls the existing environment, save, and build or run navigation handlers. The landing page offers **Create with AI** when NukeAI resolves the create-project prompt action.

The Run tab owns the readiness checklist, streamed log, cancel control, and session history. The Results tab owns metrics, residual/history charts, artifacts, and the Markdown report. The Sweeps tab lists saved plans, starts or retries variants, and opens their attempts in Results.

`createSweep` stores a versioned `plan.json` under `<stem>.runs/.sweeps/<id>/` with the base inputs, timestamp, parameter, and ordered values. The backend validates the template, range, and maximum of five values. Each variant applies one override to a copy of the saved inputs and routes through the ordinary streamed solver and run store. The attempt record includes the sweep ID, variant index, and attempt number. An atomic directory rename publishes the snapshot and record together and prevents competing starts from claiming the same attempt.

`listSweeps` derives current status, previous attempts, and the first reported successful k-eff from run records. `startSweepVariant` checks the next incomplete index and requires the previous run ID for a retry. The frontend advances after each successful variant and can recover state from disk when reopened. `cancelRun` targets the active variant's streaming job. `exportSweep` writes `comparison.csv` or versioned `comparison.json` inside the plan directory with paths relative to that export.

The OpenMC handoff dialog lives in `src/browser/widgets/openfoam-openmc-handoff-dialog.tsx`; its pure form model owns validation, request building, preview/apply gating, range formatting, and the patched project name. The dialog is a renderer: Preview calls `previewOpenMcNuclearData`, Apply calls `applyOpenMcNuclearData`, Auto-detect calls `discoverOpenMcDomains`, and a successful apply hands the returned state and patched path back to the dashboard. The dialog never exposes raw dictionaries or shell fields.

See [Python Backends](python-backends.md) for the request/result contract and [Testing](testing.md) for the verification commands.
