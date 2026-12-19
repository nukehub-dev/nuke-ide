# OpenFOAM Studio

## Purpose

Optional workbench for guided foamForNuclear models, structured custom OpenFOAM cases, and
inspection of external case output. The durable artifact is a NukeIDE-owned `.nuke-openfoam`
project. Guided cases build through the FFN API; custom cases build laminar, heated, or fluid–solid
OpenFOAM cases on block or named Gmsh meshes with local MPI.
Both use managed streaming, saved runs, and native field viewing.

## Ownership

All files under `extensions/openfoam-studio/` except generated artifacts (`lib/`, `node_modules/`,
`*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- RPC (`src/common/openfoam-studio-protocol.ts`): `OpenFOAMStudioBackendService` (Symbol) at
  `OPENFOAM_STUDIO_BACKEND_PATH = '/services/openfoam-studio'` with `checkEnvironment`, `getToolchainInstaller`,
  `listSolvers`, `listTutorials`, `buildCase`, `runCase`, `runCaseStream`, `runCaseStreamEvents`,
  `cancelRun`, `listSavedRuns`, `listRunFields`, `exportRunField`, `exportRunFrame`, `summarizeRunModel`, `profileRun`,
  `measureRunPatch`, `measureSurfaceHistory`, `readRunEngineeringInputs`, `compareRunInputs`, `verifySweep`, `createSweep`, `listSweeps`, `startSweepVariant`, `exportSweep`, `writeEngineeringReport`, `readRunHistory`, `summarizeResults`,
  `exportRunDerivedView`, `discoverOpenMcDomains`, `previewOpenMcNuclearData`, `applyOpenMcNuclearData`, `customCase` (`inspectMesh`, `measureThermalBenchmark`, `measureHeatBudget`), `previewCaseCopy`, `createCaseCopy`, `previewCaseEdit`, `applyCaseEdit`, `restoreCaseEdit`, `listToolchains`, `registerToolchain`, `validateToolchain`, `removeToolchain`, `setCurrentToolchain`, `resolveToolchain`, `remoteJob`, and `listRemoteCheckpoints`.
  Every result carries `success`, `findings`, and an optional `error`.
- Toolchain provider (`src/common/openfoam-toolchain.ts`, `src/node/openfoam-toolchain-store.ts`,
  `src/browser/openfoam-toolchain-provider.ts`, `src/browser/openfoam-toolchain-service.ts`): version-1 nuke-core
  descriptors for existing `etc/bashrc` trees, bounded discovery, explicit validation through `checkEnvironment`, and
  project/global/current resolution used by every RPC spawn. A logical `toolchainId` lives in project state.
  Unresolved pins block spawns, and removed registrations reserve their ids. The Environment card shows a compact
  summary and **Manage toolchains** opens the panel in a `NukeDialog`; the same dialog serves Nuke Tools. Rows name
  their root, managed trees carry `payload.openfoamManaged` plus a badge, detected trees validate on registration, and
  incomplete managed trees offer **Repair in terminal**. See `docs/user/toolchains.md` and `docs/dev/architecture.md`.
- State (`src/common/openfoam-state-schema.ts`): `OPENFOAM_STATE_SCHEMA_VERSION = '0.1.0'`,
  suffix `.nuke-openfoam`, a structured custom draft, an external case reference, or a template solver and id, mesh, nuclear
  data, boundary conditions, run settings, artifacts, and an optional logical `toolchainId`. `createDefaultOpenFOAMState()`
  returns the guided `slab-1d-1g` slab; `validateOpenFOAMState()` returns `openfoam.*` findings.
- Project lifecycle (`src/browser/openfoam-state-manager.ts`): owns state, path, dirty flag, recent
  paths, open/save/new, and validation through Theia `FileService`. Recent entries are pruned against
  `FileService` and follow preference changes across tabs. The frontend registers a `.nuke-openfoam` and
  `.foam` open handler, project commands, a recent-projects preference, and the hidden `nuke.openfoam.openHandoff`
  receiver. Saved documents are `{ version, state }`.
- Backend (`src/node/`): spawns `python/ffn_service.py` in the configured interpreter with one
  temporary request JSON, reads one stdout result, and kills process groups. `--stream` reads bounded
  NDJSON run events; `openfoamStudio.bashrc` wraps spawns in a validated `/bin/bash -lc` source script
  that isolates the bridge argv from OpenFOAM's positional-parameter handling.
  Invalid paths return `openfoam.invalid-bashrc`; the bridge imports foamForNuclear lazily.
- Managed setup (`python/install_openfoam_toolchain.sh`): installs OpenFOAM and FFN under
  `~/.nuke-ide/toolchains/openfoam-studio/src`; Electron unpacks it through `extensions/*/python/**/*`.
  `getToolchainInstaller` resolves the absolute script and selected interpreter without a Python probe.
  The installer pins the verified FFN commit (upstream publishes no tags; `FFN_REF` overrides) and
  verifies the OpenFOAM v2606 tarball SHA-256 before extracting, recording both in `toolchain-info.txt`.
- Frontend (`src/browser/`): `OpenFOAMFrontendService` is a pass-through proxy with no physics; it
  resolves project runtime settings and workspace defaults for spawn requests. Pure models own form
  defaults, descriptor parameters, validation, requests, run-stream reduction, gates, and display
  formatting; the widget is a renderer. Dashboard controllers own the run-stream, summarize, sweeps,
  and toolchain-action clusters plus the Run-tab Solver-log, Environment-card, and Case parameter-form
  renders (cluster map in the run-stream controller header); the widget delegates one line per method.
- Templates: `slab-1d-1g` (guided), `2d-fftf` (fixed reduced wedge core with sodium one-phase TH),
  `generic-pwr` (fixed 2D r-z OFFBEAT rod), `3d-small-esfr` (reduced 10° wedge sector ported from the FFN
  `3D_SmallESFR` tutorial), `msr` (reduced radial-band wedge port of FFN `2D_MSFR`; pump momentum omitted
  because FFN v2512 `Pump` is broken upstream), and `htgr` (reduced 10° pebble-bed wedge port of FFN `3D_HTR-10`;
  constant-property helium at inlet state — the pinned API has no helium class — plus a uniform
  `powerDensityStructure` seed field because v2512 pebble C++ reads `powerDensity` while Python exports
  `powerDensityNeutronics`) are buildable through the FFN API and qualified by gated real build+runs. The shared
  wedge sector is 10° (2° near-axis slivers SIGFPE'd coupled tet-overlap mapping in source-built OpenFOAM). CI gated
  RUNs xfail at runtime on the SIGFPE signature pending the upstream report (local runs pass; builds stay strict). Wedge model
  metrics (sector power, inlet/outlet temperatures) cover FFTF, SmallESFR, MSFR, and HTGR; HTGR adds peak pebble
  fuel temperature. `sfr`, `offbeat-fuel-pin`, and `triso-benchmark` stay reference-only. Builds write
  `<project>.nuke-openfoam` and `<project>/` and never start the solver.
- Custom readiness scopes the probe to mesh build, local run, remote preparation, or saved-field reading. Remote connection checks
  are explicit and read-only. Guided templates keep their own environment checks. See `docs/dev/python-backends.md`.
- Dashboard runs preserve each attempt in `<stem>.runs/` and recover its summary, input, and log in
  Results. While the same backend owns a running saved job, reopening its project reattaches live monitoring. Completed FFTF and OFFBEAT runs expose written region, time, and cell-field selections.
  Exports live inside the saved attempt. Legacy `exportRunTemperature` still exports the FFTF surface.
  Run playback serves exact times and compatible cell quantities to Nuke Visualizer. See `docs/dev/architecture.md`.
- Results compares metrics from the latest complete writes of two saved runs with the same template.
  Sampling, scope, and units are defined in `docs/dev/python-backends.md`.
- Results keeps one project reference and three views (Overview, Fields, Sampling). Attempt names and notes live in
  the attempt-owned `display.json`; the reference ID lives in project state. Filters retain the current selection.
  Input comparison reads the two owned snapshots and shows changed solver settings. See `docs/dev/architecture.md`.
- Run Review assembles a read-only preflight from validation, scoped readiness, the retained build, and run settings.
  Findings carry a stage and one closed location (Case field, log line, patch, owned artifact). The existing Run
  action stays authoritative; a blocked review offers one next action. See `docs/user/run-review.md`.
- Saved attempts keep optional versioned `evidence.json` beside `run.json`; `listSavedRuns` exposes it when valid,
  and Results derives completion, convergence, conservation, and field availability independently. Conservation
  reads the signed CHT `sampleInterface` balance or the heated `sampleCase` residual, with a visible criterion and
  window; unsupported or incomplete balances stay unavailable. Older attempts without evidence stay readable.
  See `docs/dev/architecture.md`.
- Saved attempts own optional version-1 runtime provenance in `run.json`: frozen solver, execution mode,
  process count, applied logical toolchain/provenance, and explicit bridge or remote observations. Missing or
  invalid records read as unavailable and never block replay, sweeps, reconnect, or downloads. See `docs/dev/runtime-provenance.md`.
- `compareOpenFOAMRuntime` is the pure, bounded Continue preview; it never launches or rewrites historical
  evidence. A failed pinned source script exits with `openfoam.source-script-failed` and must not fall through
  to ambient OpenFOAM. See `docs/user/runtime-evidence.md`.
- Results evaluates the laminar channel benchmark against the analytic plane Poiseuille reference. **Use benchmark
  channel** fills the documented 0.1 m case; `sample-position` values compare against the containing-cell average,
  not the point value at a wall. Mesh-refinement sweeps add an optional three-grid GCI study. Results exports one
  self-contained HTML report plus matching JSON evidence through `writeEngineeringReport`. Engineering evidence uses frozen attempt inputs,
  retained mesh logs, and exact writes. See `docs/user/benchmarks.md`.
- Mesh inspection keeps versioned per-region evidence: artifact/size/fingerprint, check state, log, metrics, Gmsh zones,
  and verified v2606 checker cell sets. CHT exports `mesh.vtk` and `mesh.solid.vtk`; older records stay readable.
  Checker labels map through original OpenFOAM cell labels with load-revision region switching. See `docs/user/mesh-inspection.md`.
- `exportRunDerivedView` generates one bounded temperature isosurface or inlet-seeded streamline VTP under the
  attempt-owned `derived/` cache. `openfoam-derived-view-widget` extends the shared native field series with an
  overlay, exact seed/speed/range evidence, and named views stored additively in Results preferences; the outline
  restores them at their exact write. External cases stay read-only. See `docs/user/derived-views.md`.
- The dedicated two-layer conduction fixture is selected by the additive `thermalBenchmark` custom-state field.
  `measureThermalBenchmark` evaluates cell-centre temperatures, paired interface values, flux, and rate against the
  frozen analytic reference; `measureHeatBudget` returns raw boundary, interface, source, and inventory terms for the
  deterministic budget model. Rates belong to the exact evaluated write, and missing coverage stays a named gap.
  See `docs/user/thermal-validation.md`.
- `openfoam-thermal-integration.ts` integrates per-term W histories into a J budget with cadence, coverage, and gaps;
  whole-case totals need a paired-interface check. `openfoam-transient-slab.ts` holds the slab reference;
  `measureHeatBudget` returns series with `includeHeatSeries`. See `docs/user/thermal-validation.md`.
- The integrated-budget Results panel is `widgets/openfoam-thermal-energy-budget.tsx` with its pure model in
  `openfoam-thermal-energy-budget-model.ts`; the dashboard owns wiring and report projection. Attempt details and the
  HTML/JSON report show the same portable runtime and integrated-energy sections; no machine paths enter either.
- Editable copies are additive `editableCopy` records on an external project. A Node helper stages a bounded serial
  input set and publishes atomically; the edit helper tokenizes `system/controlDict`, previews per-entry spans for
  direct numeric entries (≤64 per change, legacy single-`endTime` requests still work), blocks unresolved
  top-level includes, applies against expected hashes, and restores one previous revision.
  The imported source stays read-only.
  See `docs/user/editable-copies.md`.
- The dockable `openfoam-run-monitor` widget charts residual and Courant history from attempt-owned logs through the
  bounded `readRunHistory` RPC, links a written sample to the exact Visualizer frame, and tracks the displayed
  Visualizer write as its chart cursor. The dockable `openfoam-results-outline` widget groups attempts, regions,
  patches, writes, samples, and the saved comparison; its sample action focuses the exact saved sample in Results.
  Commands are `nuke.openfoam.openRunMonitor`, `nuke.openfoam.openResults` (run, view, optional sample),
  `nuke.openfoam.openResultsOutline`, `nuke.openfoam.focusResultsOutline`, and `nuke.openfoam.reopenComparison`.
  Outline visibility controls the native attempt view. Patch isolation exports one owned patch surface. No read starts a solver. See `docs/user/run-monitor.md`.
- Saved field comparison opens two owned attempts in linked Visualizer panes. Differences require a common exact write, ordered mesh,
  and matching quantity and explicit vector component. Playback preserves solver precision.
  See `docs/dev/architecture.md`.
- Results stores named point probes, line profiles, and cut planes in the project and samples exact local writes from
  owned attempts. The selected region and cell-field identity are explicit. Plane and named-patch measurements report
  area, area-weighted means, and signed flow at one write or across a history. CSVs retain the source and units. Placement returns an
  unsaved draft from the displayed frame and uses the stored plane normal for offsets. See `docs/dev/python-backends.md`.
- Runtime readiness rows lead to the affected setting: project Python, OpenFOAM source script, or the remote profile.
  Requirements name the Python, local shell, IDE backend, or remote host that supplies them. Rechecks stay scoped to the action. See `docs/dev/architecture.md`.
- OpenMC handoff (`widgets/openfoam-openmc-handoff-model.ts`, `openfoam-openmc-handoff-dialog.tsx`):
  Materials & Nuclear Data → **From OpenMC…** opens one dialog with project/statepoint/model, energy
  edges, delayed groups, state name, scattering order, prompt nu-fission, repeatable
  domain/type/zone/fuel-fraction rows, and **Auto-detect domains**. Preview maps zones and ranges
  read-only; Apply writes `<stem>.openmc.nuke-openfoam` and adopts its state. The original project
  is never overwritten and the solver never runs. OpenMC Studio reaches the same dialog through
  `nuke.openmc.sendToOpenFoam`; only `.nuke-openfoam` targets are accepted.
- The landing offers **New project** (one picker with a blank draft and templates), **Open project or case** (one dialog for `.nuke-openfoam`, `.foam`, or a case folder), and **Create with AI**. Incomplete custom drafts save and reopen.
  Custom cases support icoFoam and buoyantPimpleFoam on checked block or named Gmsh meshes, and chtMultiRegionFoam on a
  rectangular fluid–solid channel or a named conformal Gmsh mesh. See `docs/dev/python-backends.md`.
- Boundary previews use region and patch name as the selection identity. Gmsh assignments preserve verified roles and require review
  after geometry changes. See `docs/dev/architecture.md`.
- The fluid–solid profile checks both regions and saves interface heat history. CAD handoffs keep source units and mesh revision.
  Named meshes support local MPI with per-region decomposition. Continuation requires matching fields. See `docs/dev/python-backends.md`.
- Remote attempts freeze the generated custom case and pin its SSH target. IDE-local profiles configure SSH and optional Slurm,
  plus an optional transfer timeout (60–86400s, default 1800) applied to stage/fetch only.
  Downloads keep the selected time and preserve the remote outcome, and verify a worker-generated SHA-256 manifest before
  publishing. The `cleanup` remote action removes a stopped attempt's remote working directory only. See `docs/dev/architecture.md`.
- Heated custom cases support thermal wall conditions, inlet ramps, local MPI, and saved block convergence sweeps.
  The solver writes boundary fluxes, volumetric heat and comparison metrics. See `docs/dev/python-backends.md`.
- Heating maps preview power coverage for regular blocks or tetrahedral CFD cells. Saved CFD handoffs carry the
  mesh checksum, run and time identifiers, and optional OpenMC tally provenance. See `docs/dev/architecture.md`.
- Continuations verify local checkpoints, review the end-time change, and seed a separate attempt from an exact custom write.
- External cases use read-only source references. Generic fields, patch histories and FESTIM snapshot
  handoff share saved source resolution with Results. See `docs/dev/architecture.md`.
- The Case tab guides review, save, and build for the active project through a dismissible quick
  start and an active parameter form. Custom findings carry field paths for the case checklist and AI links. See `docs/dev/architecture.md`.
- Dirty project discards use the shared Theia `ConfirmDialog`, never `window.confirm`.
- Dashboard context: publishes the bounded tab/project/environment/validation/run snapshot from
  `refresh()` and synchronously on show, then hides it on hide/dispose. The header Ask AI menu resolves
  the OpenFOAM prompt actions and executes only the neutral NukeAI prompt command; Nuke Tools
  mirrors Validate/Explain/Diagnose. `requestSessionReset()` clears project-scoped build/run state.
  See `docs/dev/architecture.md`.
- Status bar: the dashboard claims Nuke Core status-bar visibility while shown. OpenFOAM Studio also
  owns `openfoam-studio.toolchain`, shown only while visible and labeled from the shared
  `OpenFOAMToolchainStatusService` snapshot. Clicking it runs `nuke.openfoam.reviewEnvironment`;
  `nuke.openfoam.checkEnvironment` re-probes. See `docs/dev/architecture.md`.
- Project runtime executable paths are stored in local IDE settings by saved project path. The fallback is
  nuke-core Python and the `openfoamStudio.bashrc` preference. `openfoamStudio.bashrc`,
  `openfoamStudio.toolchain`, and `openfoamStudio.runTimeoutSeconds` are User-scope only (a workspace
  file must never select a sourced script); the Node backend additionally requires the canonical
  `etc/bashrc` layout. See `docs/dev/python-backends.md`.
- Sweeps freeze inputs in the project run store (including the resolved run timeout), run one variant at a time, and keep every retry.
  Heated and fluid–solid block sweeps compare saved measurements against finest available variants at one exact write, with optional absolute tolerances.
- Artifacts: `openArtifact(file)` resolves `OpenerService.getOpener` (XDMF/VTKHDF/VTX →
  nuke-visualizer, others default); Run/Results rows are tooltip-labeled buttons and transient
  dashboard outcomes (saved/opened/built/finished/failed) report through Theia notifications, not
  inline boxes. Docked-panel notices (monitor/outline/mesh/case-edit/sub-panels) stay panel-local
  as unboxed captions/alerts. Build file lists stay informational.
- NukeAI boundary (`src/browser/capabilities/`): read-only case, environment, sweep, and run inspection (run status/explain fall
  back to the latest saved attempt when the session snapshot has no run) plus structured template, blank draft, parameter, readiness-fix,
  and named boundary previews with confirmation and scoped session undo. Results passes bounded
  evidence for a specific saved attempt. AI tools stay within declared case fields and never launch solver processes.
  `OpenFOAMUiContextService` publishes the bounded dashboard snapshot and the context contribution omits
  OpenFOAM actions when the dashboard is closed. Commands use the `nuke.openfoam.*` namespace; the dashboard
  is `openfoam-dashboard`, and Nuke Tools ids include `openfoam.workspace.open`, `openfoam.environment.check`, and
  `openfoam.toolchain.manage` under the shared Environment section. See `docs/` for the surfaces.
- `readEngineeringEvidence` accepts one opaque id for a selected mesh finding or thermal term/gap. Mesh payloads
  revalidate build, region fingerprint, and verified membership; thermal payloads revalidate attempt revision and
  audited writes. Contextual **Explain with AI** and its **Open evidence** link share the same resolver; without
  NukeAI the row controls are absent. See `docs/user/nukeai.md` and `docs/dev/architecture.md`.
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
