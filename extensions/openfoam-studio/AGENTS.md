# OpenFOAM Studio

## Purpose

Optional workbench for nuclear reactor multiphysics through **foamForNuclear (FFN)**, the
OpenFOAM-based GeN-Foam and OFFBEAT platform. The durable artifact is a NukeIDE-owned
`.nuke-openfoam` project built through the FFN Python API; raw OpenFOAM dictionaries are never
authored or edited in the IDE. The shipped surface probes the toolchain, builds the guided
one-group slab, converts an OpenMC statepoint into FFN nuclear data through a preview/apply
handoff, runs the case, summarizes k-eff, power, residuals, and artifacts, shows read-only
nuclear-data and template-reference summaries, plans a bounded session sweep and comparison, and
opens artifacts through the Theia opener chain.

## Ownership

All files under `extensions/openfoam-studio/` except generated artifacts (`lib/`, `node_modules/`,
`*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- RPC (`src/common/openfoam-studio-protocol.ts`): `OpenFOAMStudioBackendService` (Symbol) at
  `OPENFOAM_STUDIO_BACKEND_PATH = '/services/openfoam-studio'` with `checkEnvironment`,
  `listSolvers`, `listTutorials`, `buildCase`, `runCase`, `summarizeResults`,
  `previewOpenMcNuclearData`, and `applyOpenMcNuclearData`. Every result carries `success`,
  `findings`, and an optional `error`.
- State (`src/common/openfoam-state-schema.ts`): `OPENFOAM_STATE_SCHEMA_VERSION = '0.1.0'`,
  suffix `.nuke-openfoam`, solvers `GeN-Foam`/`OFFBEAT`, template ids, structured mesh, nuclear
  data, boundary conditions, run settings, and artifacts. `createDefaultOpenFOAMState()` returns
  the guided `slab-1d-1g` slab; `validateOpenFOAMState()` returns `openfoam.*` findings.
- Backend (`src/node/`): spawns `python/ffn_service.py` in the nuke-core selected interpreter with
  one temporary request JSON, reads exactly one stdout result object, and kills process groups on
  timeout or shutdown. The Python bridge imports foamForNuclear lazily and validates before use.
- Frontend (`src/browser/`): `OpenFOAMFrontendService` is a pass-through proxy with no physics.
  The pure dashboard model (`widgets/openfoam-dashboard-model.ts`) owns form defaults, validation,
  the `buildCase` request, action gates, and display formatting.
- Guided case: `slab-1d-1g` only, built through the FFN API with editable height, axial cells,
  cross-section, end time, time step, write interval, fuel fraction, and MPI process count. A build
  writes `<project>.nuke-openfoam` and `<project>/` and never starts the solver. Run requires a
  built project and a `ready` environment; build requires foamForNuclear and a workspace.
- OpenMC handoff (`widgets/openfoam-openmc-handoff-model.ts`, `openfoam-openmc-handoff-dialog.tsx`):
  Materials & nuclear data → **From OpenMC…** opens one dialog with project/statepoint/model, energy
  edges, delayed groups, state name, scattering order, prompt nu-fission, and repeatable
  domain/type/zone/fuel-fraction rows. Preview maps zones and ranges read-only; Apply writes
  `<stem>.openmc.nuke-openfoam` and adopts its state. The original project is never overwritten and
  the solver never runs. Validation, request building, apply gating, and formatting are pure.
- Active project: the dashboard keeps the build project file or the patched OpenMC copy; Run,
  Results, readiness, and the nuclear-data summary use that file/state. A handoff apply keeps the
  case directory, clears stale run/summary results, and toasts the patched path.
- Dashboard: Environment, Guided case (buildable card plus read-only **Reactor & fuel references**
  for the eight catalog ids), Materials & nuclear data (state/zones/groups, fuel fraction,
  removal/nu-fission/diffusion min/max/mean; never raw vectors; **From OpenMC…**), Run (with the
  Run readiness strip), Results, and **Sweeps & comparison**. Pure helpers: `partitionTemplates`,
  `summarizeNuclearData`, `describeRunReadiness`, `targetProjectFile`, `runSweepGate`.
- Session sweep (`widgets/openfoam-sweep-model.ts`): varies one of `slabHeight`, `fuelFraction`, or
  `endTime` over at most five unique values, runs `buildCase`/`runCase` per `<base>-sweep-<n>`
  variant, and keeps a session-only comparison. See `docs/dev/architecture.md`.
- Artifacts: `openArtifact(file)` resolves `OpenerService.getOpener` (XDMF/VTKHDF/VTX →
  nuke-visualizer, others default); Run/Results rows are tooltip-labeled buttons and failures show
  the dashboard status alert. Build file lists stay informational.
- No raw dictionary editor, shell command field, arbitrary solver input, or NukeAI capability.
  Commands use the `nuke.openfoam.*` namespace; the dashboard is `openfoam-dashboard`, the command is
  `nuke.openfoam.openDashboard`, and the Nuke Tools id is `openfoam.workspace.open`. See `docs/` for
  the user and developer surfaces.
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
```

## Child NAD Index

- None
