# Architecture

OpenFOAM Studio follows the same extension layering as the other simulation surfaces: shared protocol in `src/common/`, a Node service in `src/node/`, and a Python bridge that owns the upstream API calls.

## Runtime flow

```text
Dashboard (browser)
  │  JSON-RPC over WebSocket
  ▼
OpenFOAMBackendServiceImpl (Node)
  │  temp request JSON, `--request`, selected interpreter
  ▼
python/ffn_service.py
  │  lazy foamForNuclear import
  ▼
foamForNuclear Python API
  │
  ▼
ESI OpenFOAM v2606 + GeN-Foam
  │
  ▼
case directory, log, reactorState, CSV/VTK artifacts
```

The OpenMC handoff uses the same bridge with a different input: an OpenMC statepoint and model XML produce FFN nuclear-data zones, and only the apply step writes a patched project copy.

The Node service writes one temporary request file per call, spawns the bridge in the nuke-core selected Python environment, reads the last stdout JSON object, and deletes the file. Progress from the bridge is stderr. Jobs are killed on backend shutdown; the service owns one process group per call.

## Shared protocol

`src/common/openfoam-studio-protocol.ts` owns:

- `OpenFOAMStudioBackendService` (Symbol) and `OPENFOAM_STUDIO_BACKEND_PATH = '/services/openfoam-studio'`.
- Environment, catalog, build, run, and summary request/result shapes.
- The OpenMC handoff request (`FfnOpenMcHandoffRequest`), zone selection (`FfnOpenMcZoneSelection`), zone summary (`FfnOpenMcZoneSummary`), and preview/apply results.
- The frontend-facing `FfnFinding` alias of the schema finding.

The public methods are:

| Method                     | Result                      |
| -------------------------- | --------------------------- |
| `checkEnvironment`         | `FfnEnvironmentStatus`      |
| `listSolvers`              | `ListFfnSolversResult`      |
| `listTutorials`            | `ListFfnTutorialsResult`    |
| `buildCase`                | `BuildFfnCaseResult`        |
| `runCase`                  | `RunFfnCaseResult`          |
| `summarizeResults`         | `SummarizeFfnResultsResult` |
| `previewOpenMcNuclearData` | `FfnOpenMcPreviewResult`    |
| `applyOpenMcNuclearData`   | `FfnOpenMcApplyResult`      |

Every method returns a result object with `success`, `findings`, and an optional `error`; missing scripts or interpreters are reported before a process is spawned.

## Project state

`src/common/openfoam-state-schema.ts` owns `OPENFOAM_STATE_SCHEMA_VERSION = '0.1.0'` and the `OpenFOAMCaseState` shape:

- `metadata` — name, optional description, created/modified timestamps.
- `solver` — `GeN-Foam` or `OFFBEAT`.
- `templateId` — guided, reactor, or fuel template id.
- `mesh` — `blockMesh` region, height, cross-section, and axial cells.
- `nuclearData` — state name plus zones with per-group cross sections, scattering matrix, spectra, inverse velocity, diffusion coefficient, integral flux, and delayed data. An optional `provenance` block records the OpenMC statepoint, model directory, and state name for converted data.
- `boundaryConditions` — patch, supported class, and optional fixed value.
- `run` — end time, time step, write control/interval, adaptive stepping, process count.
- `artifacts` — case directory, project file, log file.

`createDefaultOpenFOAMState()` returns the guided one-group slab with the foamForNuclear tutorial cross sections. `validateOpenFOAMState()` returns stable `openfoam.*` findings for an unknown solver/template, non-positive mesh or run values, mismatched group-vector lengths, duplicate patches, and unsupported boundary classes. The Python bridge validates the same project before a run.

## Process lifecycle

- The backend spawns the bridge with `detached` process groups on POSIX so cancellation and timeouts can kill solver children.
- The default timeout is one hour.
- `onStop` kills every tracked process group.
- stdout is capped at 1 MB; the bridge prints exactly one result object, so the trailing capture keeps the result line while bounding memory.

## Path policy

- `buildCase` resolves `outputDirectory` against `workingDirectory` (or the process directory) and refuses an output outside the workspace root when one is supplied.
- The project name is restricted to letters, digits, dots, underscores, and dashes.
- `runCase` resolves the project path, reads the state, validates it, and uses the recorded case directory when present.
- `summarizeResults` resolves the case directory and defaults the log to `log.GeN-Foam`.
- `previewOpenMcNuclearData` and `applyOpenMcNuclearData` resolve the project, statepoint, and model paths against `workingDirectory`. The preview writes nothing; the apply writes only `<stem>.openmc.nuke-openfoam` beside the original and never touches the original project.

The bridge never accepts a shell command, a raw dictionary, or an interpreter path from the project file.

## Frontend boundary

The package declares `lib/browser/openfoam-studio-frontend-module` as its frontend entry. The dashboard consumes the protocol symbols above and must not import the Python service or the Node implementation directly. The Environment, Guided case, Materials & nuclear data, Run, Results, and Sweeps & comparison sections share the same result shapes so the UI can render findings consistently. The dashboard keeps the active project file (the build output or the patched OpenMC copy) and passes it to Run, Results, readiness, and the nuclear-data summary.

The reactor and fuel gallery is data-only: `ffn_service.py` `TUTORIAL_CATALOG` and `OPENFOAM_TEMPLATE_IDS` list the guided id and the eight reference ids, and `partitionTemplates` splits the catalog into the single buildable guided card and the read-only references. `buildCase` still accepts only `slab-1d-1g`.

The sweep surface is UI-only over the existing `buildCase`/`runCase` methods. `src/browser/widgets/openfoam-sweep-model.ts` parses the comma-separated values, derives one `FfnBuildParameters` per variant from the guided form plus the override, builds `<base>-sweep-<n>` project names, and compares session outcomes against the first successful k-eff. The dashboard owns the sequential run loop, stop-on-first-failure behavior, and session state; it adds no RPC method, project field, run-history file, or shell path.

The OpenMC handoff dialog lives in `src/browser/widgets/openfoam-openmc-handoff-dialog.tsx`; its pure form model (`openfoam-openmc-handoff-model.ts`) owns validation, request building, preview/apply gating, range formatting, and the patched project name. The dialog is a renderer: Preview calls `previewOpenMcNuclearData`, Apply calls `applyOpenMcNuclearData`, and a successful apply hands the returned state and patched path back to the dashboard. The dialog never exposes raw dictionaries or shell fields.

See [Python Backends](python-backends.md) for the request/result contract and [Testing](testing.md) for the verification commands.
