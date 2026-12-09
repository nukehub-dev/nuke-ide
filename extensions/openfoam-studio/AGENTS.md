# OpenFOAM Studio

## Purpose

Optional workbench for guided foamForNuclear models, structured custom OpenFOAM cases, and
inspection of external case output. The durable artifact is a NukeIDE-owned `.nuke-openfoam`
project. Guided cases build through the FFN API; custom cases export serial laminar or heated single-phase OpenFOAM cases.
Both use managed streaming, saved runs, and native field viewing.

## Ownership

All files under `extensions/openfoam-studio/` except generated artifacts (`lib/`, `node_modules/`,
`*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- RPC (`src/common/openfoam-studio-protocol.ts`): `OpenFOAMStudioBackendService` (Symbol) at
  `OPENFOAM_STUDIO_BACKEND_PATH = '/services/openfoam-studio'` with `checkEnvironment`,
  `listSolvers`, `listTutorials`, `buildCase`, `runCase`, `runCaseStream`, `runCaseStreamEvents`,
  `cancelRun`, `listSavedRuns`, `listRunFields`, `exportRunField`, `exportRunFrame`, `summarizeRunModel`, `profileRun`,
  `measureRunPatch`, `createSweep`, `listSweeps`, `startSweepVariant`, `exportSweep`, `summarizeResults`,
  `discoverOpenMcDomains`, `previewOpenMcNuclearData`, and `applyOpenMcNuclearData`, `customCase`, and `remoteJob`.
  Every result carries `success`, `findings`, and an optional `error`.
- State (`src/common/openfoam-state-schema.ts`): `OPENFOAM_STATE_SCHEMA_VERSION = '0.1.0'`,
  suffix `.nuke-openfoam`, a structured custom draft, an external case reference, or a template solver and id, mesh, nuclear
  data, boundary conditions, run settings, and artifacts. `createDefaultOpenFOAMState()` returns
  the guided `slab-1d-1g` slab; `validateOpenFOAMState()` returns `openfoam.*` findings.
- Project lifecycle (`src/browser/openfoam-state-manager.ts`): owns state, path, dirty flag, recent
  paths, open/save/new, and validation through Theia `FileService`. The frontend registers a
  `.nuke-openfoam` and `.foam` open handler, project commands, a recent-projects preference, and the hidden
  `nuke.openfoam.openHandoff` receiver. Saved documents are `{ version, state }`.
- Backend (`src/node/`): spawns `python/ffn_service.py` in the configured interpreter with one
  temporary request JSON, reads one stdout result, and kills process groups. `--stream` reads bounded
  NDJSON run events; `openfoamStudio.bashrc` wraps spawns in a validated `/bin/bash -lc` source script
  that isolates the bridge argv from OpenFOAM's positional-parameter handling.
  Invalid paths return `openfoam.invalid-bashrc`; the bridge imports foamForNuclear lazily.
- Frontend (`src/browser/`): `OpenFOAMFrontendService` is a pass-through proxy with no physics; it
  resolves project runtime settings and workspace defaults for spawn requests. Pure models own form
  defaults, descriptor parameters, validation, requests, run-stream reduction, gates, and display
  formatting; the widget is a renderer.
- Templates: `slab-1d-1g` (guided), `2d-fftf` (fixed reduced wedge core with sodium one-phase TH),
  and `generic-pwr` (fixed 2D r-z OFFBEAT rod) are buildable through the FFN API. `3d-small-esfr`,
  `msr`, `htgr`, `sfr`, `offbeat-fuel-pin`, and `triso-benchmark` stay reference-only. Builds write
  `<project>.nuke-openfoam` and `<project>/` and never start the solver.
- Custom readiness scopes the probe to mesh build, local run, remote preparation, or saved-field reading. Remote connection checks
  are explicit and read-only. Guided templates keep their own environment checks. See `docs/dev/python-backends.md`.
- Dashboard runs preserve each attempt in `<stem>.runs/` and recover its summary, input, and log in
  Results. Completed FFTF and OFFBEAT runs expose written region, time, and cell-field selections.
  Exports live inside the saved attempt. Legacy `exportRunTemperature` still exports the FFTF surface.
  Run playback serves exact times and compatible cell quantities to Nuke Visualizer. See `docs/dev/architecture.md`.
- Results compares metrics from the latest complete writes of two saved runs with the same template.
  Sampling, scope, and units are defined in `docs/dev/python-backends.md`.
- Results keeps one project reference and three views (Overview, Fields, Sampling). Attempt names and notes live in
  the attempt-owned `display.json`; the reference ID lives in project state. See `docs/dev/architecture.md`.
- Saved field comparison opens two owned attempts in linked Visualizer panes. Shared scales require matching quantity and component.
  See `docs/dev/architecture.md`.
- Results stores named point probes, line profiles, and cut planes in the project and samples exact local writes from
  owned attempts. The selected region and cell-field identity are explicit. Plane and named-patch measurements report
  area, area-weighted means, and signed flow with their method labelled. Placement returns a picked point or plane from
  the shared field-series viewer as an unsaved draft. See `docs/dev/python-backends.md`.
- Runtime readiness rows lead to the affected setting: project Python, OpenFOAM source script, or the remote profile.
  Rechecks are scoped to the selected action and never submit a run. See `docs/dev/architecture.md`.
- OpenMC handoff (`widgets/openfoam-openmc-handoff-model.ts`, `openfoam-openmc-handoff-dialog.tsx`):
  Materials & Nuclear Data → **From OpenMC…** opens one dialog with project/statepoint/model, energy
  edges, delayed groups, state name, scattering order, prompt nu-fission, repeatable
  domain/type/zone/fuel-fraction rows, and **Auto-detect domains**. Preview maps zones and ranges
  read-only; Apply writes `<stem>.openmc.nuke-openfoam` and adopts its state. The original project
  is never overwritten and the solver never runs. OpenMC Studio reaches the same dialog through
  `nuke.openmc.sendToOpenFoam`; only `.nuke-openfoam` targets are accepted.
- The landing and New project picker offer blank drafts and templates. Incomplete custom drafts save and reopen.
  Custom cases support icoFoam and buoyantPimpleFoam on checked block or named Gmsh meshes, and chtMultiRegionFoam on a
  rectangular fluid–solid channel or a named conformal Gmsh mesh. See `docs/dev/python-backends.md`.
- Boundary previews use region and patch name as the selection identity. Gmsh assignments preserve verified roles and require review
  after geometry changes. See `docs/dev/architecture.md`.
- The fluid–solid profile checks both regions and saves interface heat history. CAD handoffs keep source units and mesh revision.
  Named meshes run in serial. Continuation requires matching fluid and solid fields. See `docs/dev/python-backends.md`.
- Remote attempts freeze the generated custom case and pin its SSH target. IDE-local profiles configure SSH and optional Slurm.
  Downloads keep the selected time and preserve the remote outcome; batches transfer selected exact writes sequentially with
  per-time status, retry, and stop-after-current. See `docs/dev/architecture.md`.
- Heated custom cases support thermal wall conditions, inlet ramps, local MPI, and saved block convergence sweeps.
  The solver writes boundary fluxes, volumetric heat and comparison metrics. See `docs/dev/python-backends.md`.
- Heating maps preview power coverage for regular blocks or tetrahedral CFD cells. Saved CFD handoffs carry the
  mesh checksum, run and time identifiers, and optional OpenMC tally provenance. See `docs/dev/architecture.md`.
- Continuations seed a separate saved attempt from an exact written custom case time.
- External cases use read-only source references. Generic fields, patch histories and FESTIM snapshot
  handoff share saved source resolution with Results. See `docs/dev/architecture.md`.
- The Case tab guides review, save, and build for the active project through a dismissible quick
  start, toolchain checklist, and parameter form. See `docs/dev/architecture.md` for the other tabs.
- Dirty project discards use the shared Theia `ConfirmDialog`, never `window.confirm`.
- Dashboard context: publishes the bounded tab/project/environment/validation/run snapshot from
  `refresh()` and synchronously on show, then hides it on hide/dispose. The header Ask AI menu resolves
  the six OpenFOAM prompt actions and executes only the neutral NukeAI prompt command; Nuke Tools
  mirrors Validate/Explain/Diagnose. `requestSessionReset()` clears project-scoped build/run state.
  See `docs/dev/architecture.md`.
- Status bar: the dashboard claims Nuke Core status-bar visibility while shown. OpenFOAM Studio also
  owns `openfoam-studio.toolchain`, shown only while visible and labeled from the shared
  `OpenFOAMToolchainStatusService` snapshot. Clicking it runs `nuke.openfoam.reviewEnvironment`;
  `nuke.openfoam.checkEnvironment` re-probes. See `docs/dev/architecture.md`.
- Project runtime executable paths are stored in local IDE settings by saved project path. The fallback is
  nuke-core Python and the `openfoamStudio.bashrc` preference. See `docs/dev/python-backends.md`.
- Sweeps freeze inputs in the project run store, run one variant at a time, and keep every retry.
  The guided slab and built FFTF expose up to five values for one parameter. See `docs/dev/architecture.md`.
- Artifacts: `openArtifact(file)` resolves `OpenerService.getOpener` (XDMF/VTKHDF/VTX →
  nuke-visualizer, others default); Run/Results rows are tooltip-labeled buttons and failures show
  the dashboard status alert. Build file lists stay informational.
- NukeAI boundary (`src/browser/capabilities/`): read-only case, environment, and run inspection plus
  template-parameter and create-project preview/apply with confirmation and scoped session undo. No raw
  dictionaries, shell commands, arbitrary solver input, direct run control, or OpenMC transport.
  `OpenFOAMUiContextService` publishes the bounded dashboard snapshot and the context contribution omits
  OpenFOAM actions when the dashboard is closed. Commands use the `nuke.openfoam.*` namespace; the dashboard
  is `openfoam-dashboard`, and Nuke Tools ids include `openfoam.workspace.open` and `openfoam.environment.check`.
  See `docs/` for the surfaces.
- The extension is optional at build time and depends on `nuke-visualizer`; register it in both app
  dependency lists and `scripts/with-extension-set.js` when the set changes.

## Work Guidance

- Follow repo style: 4-space indent, single quotes, no trailing commas. New sources carry the
  BSD-2-Clause header.
- Depend on published `lib/` APIs of other extensions via the package name; never import another
  extension's `src/`.
- Keep the widget a renderer: validation, request construction, and gates live in the pure model
  with unit tests. The bridge alone writes case files.
- CSS ships through `copy-css`; edit `src/browser/**` and rebuild, never `lib/`.
- UI hints use the shared `Tooltip`; no native `title` attributes or hard-coded palette colors.
- Never cite `.research/`, phase IDs, briefs, or roadmaps in tracked files; describe the stable
  contract instead.

## Verification

```bash
npx lerna run build --scope openfoam-studio
npx vitest run extensions/openfoam-studio/src/browser
python3 -m pytest extensions/openfoam-studio/tests/python -q
npx playwright test tests/ui/openfoam-studio.spec.ts tests/ui/a11y-openfoam.spec.ts
```

## Child NAD Index

- None
