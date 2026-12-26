# Nuke FESTIM

## Purpose

No-code graphical workbench for finite-element hydrogen and tritium transport simulations (FESTIM)
inside NukeIDE. The durable artifact is a NukeIDE-owned `.nuke-festim` project schema; the extension
generates a standalone `model.py` because FESTIM exposes a Python API only. The extension ships the
frozen `0.1.0` schema, state and migration services, the thirteen-tab dashboard, validated project
templates, the project run path (1 MPI process by default, guarded `mpirun -np N` above that), native
field-viewer handoff, and NukeAI read/authoring capabilities; physics sections grow additively.

## Ownership

All files under `extensions/festim-studio/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- Project schema v0.1.0 lives in `src/common/festim-state-schema.ts`
  (`FESTIM_STATE_SCHEMA_VERSION = '0.1.0'`). The default state has empty collections plus solver
  settings defaults (`transient: false`, `convergenceCriterion: 'residual'`, `elementDegree: 1`).
  See `src/common/festim-state-schema.ts`.
- Schema migration (`src/common/festim-state-migration.ts`) owns `MIGRATIONS` (empty for the current
  version), `migrateProjectFile()` (chained steps, guard-capped), and `normalizeProjectFile()`
  (fills missing sections with empty defaults while preserving every authored optional section: family,
  implicit species, traps, gas species, runtime capabilities, run config, run history). Bump the schema version only with a no-op migration.
- Ids satisfy `id != 0` and are unique per namespace (volume and surface subdomain namespaces are
  separate; codim-1 manifolds and interfaces share the surface/facet namespace). `validateFestimState()`
  enforces this plus the continuous/discontinuous family contract, species/implicit volume restrictions,
  codimension rules, and facet uniqueness; full physics validation lives in the backend validator. See
  `src/common/festim-state-schema.ts`.
- State management (`src/browser/festim-state-manager.ts`) exposes `FestimStateManager` with
  `onStateChange` / `onStateReload` / `onDirtyChange` / `onProjectPathChange`, deep-copy
  `getState()`, `setState()`, `startProject()` / `reset()`, subdomain CRUD, `hasProject` /
  `projectPath`, and `validate()` delegated to the backend service. `hasProject` is true for an
  unsaved new project; `projectPath` stays undefined until Save/Save As.
- Project lifecycle commands (`src/browser/commands/project-commands.ts`) open the template picker, prompt for a
  `.nuke-festim` file on Open, and save `{ version, state }` through the backend service (Node `fs`, not a frontend
  `FileService` write). Results **Save & Run** auto-saves an unsaved case into the workspace root as
  `<project>-<timestamp>.nuke-festim`, starts the run immediately, and scrolls the Run log into view; explicit
  Save/Save As still prompt. The dashboard (`festim-dashboard-widget.tsx`) owns the dialogs, the inline name+description
  form (`updateMetadata`), the tab-title mirror (`updateTitle`), header Save/Open/New actions, the Results Run panel
  actions (Validate/Run/Stop/Export), the empty-state template gallery, and the dismissible
  Quick Start guide (inside tab content; Results has its own run guide). Empty-state **Browse templates** and
  **Open project** actions keep explicit accessible names (matching the visible labels) and shared Tooltips when
  container queries collapse `.festim-action-label` to icon-only; keep their icons decorative and leave header actions
  distinct. See `docs/user/getting-started.md`.
- CAD mesh handoff: `nuke.festim.importCadMesh` receives nuke-core's neutral payload and `nuke.festim.importCadMeshFile`
  opens a `.festim-mesh.json`; `src/common/cad-mesh-import.ts` builds the scaffold (MeshFromXDMF, tagged subdomains,
  region links, name-only materials from `regionMaterials`, H, 573 K, zero initial concentration, VTKHDF and TotalVolume
  exports). Materials never invent Arrhenius values: the scaffold warns to assign D0/ED or pick a fusion-library entry,
  and an exact name match records only the `library`/`citation` marker. `surfaceRoles` become region-link `role` hints.
  Named facet tags become distinct surface subdomains, so `front`/`back` CAD surfaces take separate boundary conditions.
  Payload `interfaces` become LTE penalty `Interface` entries and switch the scaffold to the discontinuous family with all
  volume species restrictions and per-volume field/inventory exports; interface facets never become boundary surfaces and
  the single `exterior` fallback is dropped. `exterior` is used only when the facet map is empty; zero/duplicate ids are
  skipped with warnings. A payload `quality` summary crossing CAD thresholds adds one advisory warning without blocking
  the scaffold. Mesh → **From CAD** offers
  both, plus a button that runs nuke-cad's `Mesh for FESTIM`. The 3D starters embed their meshes in
  `src/common/cad-component-3d-mesh.ts`, `src/common/monoblock-3d-mesh.ts`, and `src/common/arc-blanket-sector-mesh.ts`
  (generated from `resources/cad-component-3d/`, `resources/monoblock-3d/`, and `resources/arc-blanket-sector/`) and materialize them with `FileService`, so they work before an environment is selected.
  The 2D unit-square fixture embeds in `src/common/unit-square-2d-mesh.ts` (from `resources/unit-square-2d/`) and
  materializes to `festim-meshes/unit-square-2d/` the same way; the 2D microstructure fixture embeds in
  `src/common/microstructure-2d-mesh.ts` (from `resources/microstructure-2d/`) and materializes to
  `festim-meshes/microstructure-2d/`.
  The AI capability shares that materialization helper and validates volume, facet, and manifest paths against the workspace.
- The Results Run panel renders `festim.validation` / `festim.run` actions from nuke-core's neutral context-action registry;
  nuke-ai contributes Diagnose Case, Validate and Explain, Diagnose Run, and Explain Run. Missing NukeAI commands hide the
  groups. The active case is published as `hasFestimCase` / `activeFestimCase` for action preconditions and `#nukeContext`.
- Run commands (`commands/run-commands.ts`) write `model.py` and delegate Validate/Run/Stop to the dashboard widget;
  `contributions/festim-toolbar-contribution.ts` shows the same actions in the tab bar while the dashboard is active.
  The widget reveals Results and calls its `forwardRef` handle, so palette, toolbar, and in-tab controls share one path.
- Nuke Tools uses the official monochrome FESTIM mark at reduced opacity for the FESTIM section and Open Dashboard command.
  See `docs/dev/architecture.md`.
- New Project calls `FestimStateManager.startProject()` (clears the path), clears `FestimActiveCase`, and the tab content
  is keyed by `metadata.created` so a project switch resets tab-local state (Results log, artifacts, chart, validation)
  while a save/rename keeps the same identity. Results stays mounted while a run is active (`runActive`), so Stop and the
  live log survive switching to an authoring tab.
- Environment integration (`src/browser/festim-environment-service.ts`) checks only the Nuke Core–selected interpreter
  against `FESTIM_CORE_PACKAGES`, lists/switches environments through a quick pick, and installs missing packages through
  `EnvironmentActionsHelper.ensurePackages`. The dashboard requests Nuke Core status-bar visibility while it is shown, so
  the status-bar environment picker can switch interpreters in place; an environment change forces a fresh health check
  before Run re-enables. Commands live in `commands/environment-commands.ts`
  (`nuke.festim.selectEnvironment` / `installPackages` / `checkEnvironment`) and are mirrored in the Results Environment
  card, the Tools menu, and Nuke Tools. Never fall back to a different interpreter.
- `FestimToolsContribution` owns the selected dashboard's Nuke Tools shortcuts and follows case availability.
  See `../nuke-core/docs/dev/tools-sidebar.md`.
- RPC surface (`src/common/festim-protocol.ts`) is `FestimBackendService` (Symbol) at
  `FESTIM_BACKEND_PATH = '/services/festim-studio'` with `validate` (`ValidateRequest` /
  `ValidateResult`), `generateModelPy` (`GenerateModelPyRequest` / `GenerateModelPyResult`),
  `runCase` (`RunCaseRequest` / `RunCaseResult`), `cancelJob` (`CancelJobRequest`),
  `fitCase` (`FitCaseRequest` / `FitCaseResult`), `fitCaseProgress` (`FitCaseProgressRequest` / `FitCaseProgress`),
  `healthCheck` (`HealthCheckRequest` / `HealthCheckResult`), `listHtmMaterials` / `listHtmProperties` /
  `getHtmMaterialCard` (`Htm*Request` / `Htm*Result`), `previewOpenMcHandoff` /
  `applyOpenMcHandoff` (`OpenMcHandoff*Request` / `*Result`), and `previewCfdHandoff` /
  `applyCfdHandoff` (`CfdHandoff*Request` / `*Result`). The apply results carry the updated
  `FestimState` (OpenMC writes it to the patched copy; CFD writes the XDMF/HDF5 artifacts and returns it).
  Codegen reports skipped sections (`FestimCodegenReport`), never silently dropping them.
- OpenMC handoff: `nuke.festim.openMcHandoff` opens `tabs/openmc-handoff-dialog.tsx` from Sources → **From OpenMC**,
  the Command Palette, or OpenMC Studio's **Send to FESTIM**; preview returns descriptors + patch, apply writes
  `model.py` + `<stem>.patched.nuke-festim` and adopts the returned state. Uniform per-volume means stay the default;
  **Spatial (same mesh)** turns one unstructured mesh-filter tally on a Cartesian `MeshFromXDMF` case into a DG0
  `read_function_from_file` source checkpoint with explicit source rate/scale/unit and centroid/vertex proof. Structured
  or mismatched meshes fall back to uniform without interpolation. NukeAI exposes preview/apply (apply never MCP).
  See `docs/user/openmc-handoff.md`.
- CFD handoff (`nuke.festim.importCfdFields`, `tabs/cfd-handoff-dialog.tsx`): Mesh → **From CFD**, the palette, and Nuke Tools open a
  one-shot OpenFOAM import. OpenFOAM Studio can prefill the case marker, time, and optional saved-attempt provenance; preview is read-only and apply writes `<stem>.cfd-mesh.xdmf`/`.cfd-facets.xdmf`/`.cfd-fields.h5` plus the
  state (XDMF mesh, volume 1 + patch surfaces, U/T/source checkpoints, material `D_eff` override, `cfd` provenance). Codegen emits
  `F.Material(D=cfd_D_eff)` and omits that material's `D_0`/`E_D`. Same-mesh only; re-import reuses the mesh id and Remove import
  keeps the files; validation is `cfd.*` + `materials.cfd-diffusivity-reference`. See `docs/dev/state-model.md`.
- Python requirements live in `src/common/packages.json` (single source of truth, groups `core` and
  `health`). `festim >=2.2,<2.3` is a required conda dependency with `minVersion: "2.2"` and
  `maxVersion: "2.3"`; shared entries (`h5py`, `meshio`, `numpy`, `mpi4py`) match `nuke-core`'s
  `package-registry.json` spec-for-spec; FEniCSx support is a conda range (`fenics-dolfinx >=0.8,<0.12`), never version-string parsed in TypeScript. `foam2dolfinx>=1.1,<1.2` is an optional pip-only entry for the same-mesh CFD import (DOLFINx 0.9+); the dialog promotes it to an install target because optional entries are skipped by the generic installer. The MPI `h5py` build requirement for the field-file writer is recorded in `applications/docker/environment.yml` comments.
- Python export (`src/browser/script-generator/python-exporter.ts`) is pure
  (`FestimPythonExporter.generate(request | state)`): it emits the faithful header
  (`import festim as F`) and every authored section in fixed order (mesh, subdomains,
  materials, species, reactions, sources/initial conditions, boundary conditions,
  temperature/heat, drift, enclosures/interfaces, settings, exports). Volumes are
  constructed with `material=None` and bound after the material section; `python/festim_service.py`
  carries the run-path mirror, so change both generators together and validate on the full profile.
- `GasPressure` exports resolve the gas species from the export `name` first (the Exports tab stores the gas-species name there),
  then `field`/`speciesId`/`gasSpecies`, then the first enclosure species; both generators emit `F.GasPressure(field=..., filename=...)`.
  Validation requires an enclosure and the discontinuous family and mirrors the Python filename/field findings.
- Heat handoff (`temperature.kind = 'heat-handoff'`): the generated `model.py` imports `heat_model` (which runs the
  steady heat solve on import), reuses `heat_model.mesh` so `heat_model.u` is on the hydrogen mesh, and filters
  `fixed-temperature`/`heat-flux` BCs and heat sources out of the hydrogen problem. Both generators keep the import,
  mesh, and boundary split; see `docs/user/getting-started.md`.
- Heat-only (`isHeatOnlyProject`, mirrored as Python `_is_heat_only`): a heat problem with no species and no coupled
  problem. Both generators return the runnable heat script as `model.py` (no hydrogen model), use
  `heatProblem[0].settings`, attach only `TemperatureExport`/`CustomFieldExport`, and allow a steady solve. The
  checklist marks Species done (`No species — heat-only`); a hydrogen case without species stays not ready and the
  handoff exception is unchanged. See `docs/user/simulation-dashboard.md`.
- Process launch (`src/common/festim-run-command.ts`) is pure: `buildFestimRunCommand({ python, script, mpi })` wraps
  `mpirun -np N` for `processes > 1`; `describeFestimParallelism`/`describeSerialFestimBanner` build the log summary.
  `FestimState.run` (`processes` 1–128, optional trimmed unique `hosts`) is orchestration metadata, never FESTIM
  `Settings`; Results persists it, forwards `mpi`, and renders `checkParallelGuards` findings shared with the Node runner.
  See `docs/dev/state-model.md`.
- Artifact collection filters by modification time from the run start, so unrelated files never appear in Results; failed
  runs map onto the troubleshooting playbook (`diagnoseRunFailure` over `FESTIM_TROUBLESHOOTING`).
- Results export summary (`tabs/results-summary.ts`) is pure over run CSV artifacts and authored exports: latest,
  finite min/max, sample count, kind unit, and the surface/volume name resolved from `state.subdomains` (filename
  fallback); `Profile1D` stays in the chart; malformed/non-finite cells are skipped and reads memoize per artifact change.
- Results derived series (`tabs/derived-series.ts`, pure): bounded CSV combination (`+ - * /`, parentheses,
  `abs`/`min`/`max`) over run artifacts with common-window interpolation and explicit errors; saved only as run-level
  `runHistory[].derivedSeries` (max 4, never `model.py`). Chart/panel/report: `results-chart.tsx`,
  `derived-series-panel.tsx`, `run-report.ts`; see `docs/user/simulation-dashboard.md`.
- Run history/comparison (`tabs/run-comparison.ts`): successful runs append one export-summary entry (cap 20, no
  paths) and saved derived series appear as extra rows by name; `compareRuns` reports delta/relative change, flags
  `|relative| > 5%`, and keeps missing rows visible. Results labels runs inline and clears behind a confirmation;
  remesh/rerun stays manual. See `docs/dev/state-model.md`.
- Conservation/report (`tabs/conservation.ts`, `tabs/run-report.ts`, pure): `residual = ΔN + ∫J_out dt` from
  `TotalVolume` and a trapezoidal `SurfaceFlux` integral; `checked` needs both exports, full coverage, and no
  sources/traps/reactions. Missing/malformed terms stay explicit; `<project>-report.md|json` uses basenames only.
- Run observability/queue/sweeps (`tabs/run-progress.ts`, `run-queue.ts`, `sweep-plan.ts`, pure): Results parses the log
  tail for step/time/dt/Newton/residual/elapsed/ETA, queues up to eight sequential local runs, and plans bounded scalar
  sweeps with per-run folders. Queue state is in-memory; Results stays mounted while rows exist, and no new solver RPC
  or remote execution is introduced. See `docs/dev/state-model.md`.
- Handoff explanations (`capabilities/festim-cfd-explain-context.ts`, `festim-cad-explain-model.ts`): `nuke.festim.explainCfdImport`
  and `nuke.festim.explainCadImport` are read-only capabilities over bounded, published preview/import-time evidence (field ranges,
  `D_eff`, patch mapping, mesh quality, scaffold effect); `summarizeCase` inventories carry resolvable entry ids for scoped authoring.
  See `docs/dev/ai-capabilities.md`.
- Run plans (`capabilities/festim-run-plan.ts`, `festim-run-plan-capabilities.ts`): `nuke.festim.previewRunPlan` is a
  read-only case/environment/guard/sweep preview with a `changeSet` but no writes. `nuke.festim.applyRunPlan` is a
  confirmed execute, never MCP or undoable, that re-checks and enqueues through Results so the run is visible and
  cancellable there; `nuke.festim.runPlan` only opens Results with the plan. See `docs/dev/ai-capabilities.md`.
- Solver settings (`src/common/festim-state-schema.ts`): additive fields keep the frozen version. `petscOptions` keeps the
  curated slice and refuses SNES keys. `FESTIM_PETSC_PRESETS` (`default`, `3d-amg`, `coupled-fieldsplit`) writes
  `petscOptions` from the Settings pick; `festimPetscPresetOptions`/`matchFestimPetscPreset` keep custom JSON intact, and both
  generators emit `petsc_options` on the hydrogen problem. `atol`/`rtol` are positive constants or `t`-only callables; the full
  `Stepsize` surface (growth, cutback, target iterations, max step, milestones, tolerance) is authored, validated, and emitted
  by both generators. See `docs/dev/state-model.md` and `docs/user/coverage.md`.
- CAD ingestion (`src/common/festim-state-schema.ts`, `python-exporter.ts`): mesh kinds `mesh1d|xdmf|dolfinx` keep the fixed order (mesh → … → drift → problem); `MeshFromXDMF` locals map the two-file volume+facet tag names (meshio `Grid` or `XDMFFile` `mesh`/`mesh_tags`) with `regionLinks` (CAD selector → `id`, deterministic sorted ids, remesh-stability audit) and coordinate-predicate locators whose fallback claims all entities only when a single bare subdomain exists.
- Drift and restarts (same files): `SoretTerm` (`Q*` eV), `ElectromigrationTerm` (`z`, potential V), `StressDriftTerm`
  (`partialMolarVolume` m3/mol, `hydrostaticStress` Pa positive in tension; supplied field, constant/`x`/`t`/`T` callable,
  zero-`V_H` and uniform-stress warnings, no `fem.Function` upload), `AdvectionTerm` (`VelocityField` exactly-`("t",)` guard or
  static spatial `expression` with one component per 2D/3D ambient dimension; `t` references refused), deprecated
  `advection_terms` accepted with warning, divergence-form + `Pe = |v|h/D` advisory, `OutflowBC` outlet hint;
  checkpoint fields (`filename`, `name`, `timestamp`, `mesh`, `backend` `adios2|h5py`, `family`/`order`) map to
  `read_function_from_file` (viz-format read-back refused by dofmap); solver logs (`INFO`/`DEBUG`) map to the
  troubleshooting playbook (`FESTIM_TROUBLESHOOTING`).
- Spatial velocity codegen (`FestimVelocityField.kind = 'expression'`): `args:['x']`, one component per ambient dimension,
  2D/3D only. Both generators emit `basix`/`dolfinx.fem.functionspace` + `Function` + `interpolate` on the model mesh and pass
  the vector function to `F.AdvectionTerm`; see `docs/dev/state-model.md`.
- Drift tab velocity modes: **Time callable**, **Spatial expression**, **Uploaded function**. Spatial expression inputs follow
  the mesh ambient dimension (2 or 3) and feed both generators; time-dependent fields stay on `callable(t)`, 1D advection keeps
  the constant/callable path; uploaded vector checkpoints are read on the model mesh with io4dolfinx, and the same-mesh CFD import supplies one.
  See `docs/user/simulation-dashboard.md` and `docs/user/getting-started.md`.
- Checkpoint imports use the shared `CheckpointEditor` (filename + picker, backend inferred from `.bp`/`.h5`, same-mesh default,
  explicit interpolation warning, advanced name/timestamp/family/order, clear action). Temperature, initial conditions, and
  `ParticleSource`/`HeatSource` accept checkpoints; Dirichlet/flux BCs do not (their constructors convert constants/callables,
  not `fem.Function`). IC/source checkpoints require the stored name and warn when `value` is also set.
- Checkpoint restart (`tabs/checkpoint-restart.ts`) is pure: `buildCheckpointRestartState(state, options)` validates the
  file/name/time and clones the case into a new unsaved state, replacing concentration ICs per species/volume with
  `read_function_from_file` imports (stored name defaults to the species name, backend inferred, current mesh), setting
  transient/finalTime/stepsize, clearing `runHistory`, and preserving every other section. Results **Restart from checkpoint…**
  opens the dialog; the dashboard adopts the state through `startProject()` (no path, original file untouched) and opens
  Sources & ICs. Never runs automatically.
- Field exports author **Times (s)** (finite positive, sorted/deduped, near-duplicate warning, empty = every step) for species,
  temperature, custom fields, reaction rates, and the 1D profile; checkpoint backends are inferred and emitted explicitly.
  Non-Cartesian derived quantities are refused except `SurfaceFlux`; mixed-domain `CustomFieldExport` time dependence is preflighted.
- Validation navigation (`tabs/validation-navigation.ts`) maps findings and checklist items to the owning tab and card anchor; cards
  carry `data-festim-path` (`<collection>.<id>`) and `FestimDashboardWidget.focusFinding(target)` switches tabs, scrolls, and focuses
  the first editable control. Results Fix/Previous/Next and checklist chips share this model; see `docs/user/simulation-dashboard.md`.
- Coverage (`src/common/coverage.ts`, pure) summarizes surfaces (covered / symmetry no-flux / unassigned), volumes (material binding
  plus source/IC counts), advisory region-link findings, and counts. The Mesh tab renders it read-only; rows and Fix reuse
  `focusFinding`, never a second focus mechanism. Coverage never adds validation errors or changes physics.
- `displayUnits` is optional, display-only state (`length`, `concentration`, `energy`, `pressure`, `time`). `src/common/units.ts`
  converts at input boundaries; tabs write canonical values, normalization preserves the preference, validation rejects unknown
  enum values, and codegen ignores it. Expressions, per-species maps, and solubility units stay canonical. See `docs/user/units.md`.
- `FestimState.cadSource` is a display/source hint copied from the CAD handoff and never emitted into `model.py`. Mesh **Show in CAD**
  executes `nuke.cad.selectRegions` by command id only (no nuke-cad import), disables rows without a selector or an existing source, and
  reports command failures without blocking the dashboard. A selector resolves directly or through a manifest surface that names its
  parent volume; a facet-only selector is reported, never guessed. Selection is body-level; see `docs/user/coverage.md`.
- Review & Run (`tabs/run-review.ts`, `tabs/run-review-dialog.tsx`) projects the Setup Checklist, validation findings, environment status,
  and parallel guards into the preflight sheet. Section Fix actions reuse the navigation model, warnings never block Save & Run, and the
  in-panel Results Save & Run opens the sheet only when local schema errors exist; see `docs/user/simulation-dashboard.md`.
- Accessibility contract: dashboard tabs use the WAI-ARIA pattern (unique ids, `aria-controls`/`aria-labelledby`, roving `tabIndex`,
  Left/Right/Home/End, Enter/Space) with one `role=tabpanel`; shared `NukeDialog` traps and returns focus and labels its title. FESTIM
  surfaces keep `role=status`/`alert` live regions, `prefers-reduced-motion`, and contrast-blended tokens; `tests/ui/a11y-festim.spec.ts`
  fails on serious/critical axe findings. See `docs/user/accessibility.md`.
- The dashboard's empty card uses the shared centered action row so starter, open, and AI actions wrap in narrow panes.
- Dashboard tabs (`src/browser/widgets/festim-dashboard/tabs/`) own the full-physics UI: `tab-registry.ts`
  exports the `DashboardTabContribution` symbol, the sorted registry, and static tab metadata (Mesh, Materials,
  Species & Reactions, Sources & ICs, Boundary Conditions, Drift, Temperature & Heat, Enclosures, Interfaces,
  Manifolds, Settings, Exports, Results).
  `MeshTab` edits `vertices`/`coordinateSystem` plus 1D `borders`/`x`; `MaterialsTab` edits single/dict
  Arrhenius maps with the Sievert≠Henry warning; `SpeciesReactionsTab` edits mobile/immobile/implicit species
  and all four reaction classes; `SourcesIcsTab` edits particle/heat sources and initial conditions and opens
  the OpenMC handoff (**From OpenMC**);
  `BoundaryConditionsTab` edits all eight BC classes; `TemperatureHeatTab` edits analytic presets, heat, and
  coupled problems; `SettingsTab` edits the problem family, constant-or-time-dependent `atol`/`rtol`,
  `maxIterations`, `transient`, `finalTime`, `elementDegree`, `elementImmobile`, `convergenceCriterion`,
  the full `stepsize` surface (`initialValue`, `growthFactor`, `cutbackFactor`, `targetNbIterations`,
  `maxStepsize` constant/callable, `milestones`, `milestoneTolerance`), `exportTimeAtol`/`exportTimeRtol`,
  `petscOptions` (validated JSON, SNES keys rejected), a **3D solver preset** pick (`Default`, `3D AMG`, `Coupled fieldsplit`,
  `Custom`), `showProgressBar`, and a `logLevel` (`INFO`/`DEBUG`)
  picker; `ExportsTab` edits the derived suite and field formats; `ResultsTab`
  puts the Execution controls and Run panel first and drives validate / Save & Run / run / cancel through
  `FestimFrontendService` with an inline validation report, export summary, CSV chart, log tail, and `model.py` preview
  (Copy/Download, plus **Restart from checkpoint…**). See `docs/dev/state-model.md`.
- **Preview model.py** opens the active case's Results tab and focuses its generated script, including for unsaved cases.
- Discontinuous authoring: Settings' **Problem family** pick (`NukeSelect`) and the shared
  `ProblemFamilyNotice` on Enclosures/Interfaces/Manifolds switch to the discontinuous family and fill only
  empty species/implicit-species subdomain lists with all volume ids. `SpeciesReactionsTab` edits each
  restriction with `SearchableMultiSelect` and a **Use all volumes** recovery; `ManifoldsTab` adds a
  codim-1 point manifold (`dim=0`) only on 1D meshes. Validation codes stay in parity with
  `_check_problem_selection`; see `docs/dev/state-model.md`.
- Shared in-tab guides live in `tabs/festim-guide.tsx` (`FestimGuide`) and render a blue banner with an optional numbered
  recipe on Mesh, Materials, Species & Reactions, Sources & ICs, Boundary Conditions, Drift, Temperature & Heat,
  Enclosures, Interfaces, Manifolds, Settings, Exports, and Results.
- Dashboard widget never solves physics or calls codegen directly: tab edits commit state copies via `setState()`,
  and runs/previews go through `FestimFrontendService` (plus the pure `FestimPythonExporter` for the preview
  text). Species links are by `speciesId`; boundary values are `number | { kind: 'tCallable', expr }` (time-only
  rejects `x`/`T`); the Results runner uses `FestimState.run` (`processes` 1–128 plus optional hosts, `mpirun -np N`
  above 1); field exports open in the native VTK viewer from the artifact chips.
- AI reads (`nuke.festim.summarizeCase`/`validateCase`/`getRunStatus`/`diagnoseRun`) read the loaded state via
  the optional `FestimStateManager` (counts, mesh class, BC inventory, stepsize, export inventory, material dict
  counts, reaction inventory, heat/coupled presence; materials, species, and temperature entries carry their ids for scoped previews) and triage
  run logs via optional `FileService` (SNES diverge → dt/mesh guidance; zero solution → `atol` guidance with
  `1e10`/`1e-10` starting point); without the state manager they resolve `ok: false`. The context contribution
  publishes `activeFestimCase` from the state manager project path with in-memory fallback. The OpenMC handoff pair
  (`previewOpenMcHandoff`/`applyOpenMcHandoff`) stores proposals, rejects stale state, and registers scoped undo.
  See `docs/dev/architecture.md`.
- Dashboard tabs own the full-physics UI: `MaterialsTab` edits single/dict Arrhenius maps (paired keys equal), the
  thermal triple, and the curated fusion library (W/EUROFER97/Be/PbLi/SiC with law/units citations);
  `SpeciesReactionsTab` edits mobile/immobile/implicit species, each species' volume-subdomain restriction in
  the discontinuous family, the `Trap` triplet builder, and all four reaction classes (Stoichiometry via duplicate reactants, `argToSpecies` guard); `SourcesIcsTab` edits particle/
  heat sources (implantation Gaussian, species-dependent values, heat `T` rejection) and initial conditions;
  `BoundaryConditionsTab` edits all eight BC classes (pressure dispatch with `GasSpecies` refused, weak penalty) and
  offers CAD-role suggestions as a click-only class change that preserves surface/species; symmetry shows the no-flux hint;
  `TemperatureHeatTab` edits analytic presets, the standalone heat problem, steady handoff, and coupled transient
  (equal `finalTime`, `dt = min(...)`); `ExportsTab` edits the derived suite (`.csv`/`.txt`), custom
  quantities/fields, reaction rates, and field formats; `GasPressure` is enabled when an enclosure exists; `ResultsTab` runs/previews only
  (export authoring lives in Exports). See `docs/dev/state-model.md`.
- Full-physics state integration lives in `tabs/festim-permeation-state.ts` as `Festim*Ext` interfaces plus pure
  validators (`validatePairedDictKeys`, `validateArgToSpecies`, `validateArrheniusBackward`,
  `validateDerivedFilename`, `suggestBoundaryConditionForRole`, `TRITIUM_HALF_LIFE_SECONDS = 3.888e8`, `FIELD_FORMATS`);
  the `FUSION_LIBRARY` data lives in `src/common/fusion-library.ts` and is re-exported here. The dashboard authors
  FESTIM-faithful field names and codegen never silently drops skipped sections.
- Enclosures tab (`EnclosuresTab`) authors `FestimEnclosureExt` (`volume`, `species[]`, `gasConstant` `k_B_SI|R`,
  `temperature` constant/`tCallable`, dict/list `surfaces`, `openings[]` positive-in with exactly-2 connection species);
  the steady lone-`PrescribedFlowRate` guard, area-measurability, and dolfinx ≥ 0.11 probe banner live in
  `tabs/festim-permeation-state.ts`.
- Interfaces tab (`InterfacesTab`) authors `FestimInterfaceExt` (exactly-two `subdomains` from volume ids, facet-unique `id` via `nextFacetId`,
  LTE `method` `penalty|nitsche`
  - `penaltyTerm`, reaction side `reactantIds`/`productIds`, `kPlus`/`kMinus` with the detailed-balance ratio warning).
- Manifolds tab (`ManifoldsTab`) authors codim-1/codim-2 `dim` on subdomains, codim-1 point manifolds
  (`dim=0`) on 1D meshes, tangential-transport/placement guards, and a dialog builder that writes the paired bulk
  `ParticleFluxBC` + manifold `ParticleSource` (`speciesDependentValue` `c_bulk`/`c_man`, `J/λ` conversion) exchange;
  `OutflowBC` stays allowed on codim-2 boundaries. Facet ids come from `nextFacetId` (surfaces, manifolds, interfaces).
- `nuke.festim.summarizeCase` counts enclosures, interfaces, and manifolds (`dim`-set subdomains) alongside the existing
  inventories; reads stay structural over the schema-owned shapes.
- Drift tab (`DriftTab`) authors `SoretTerm`, `ElectromigrationTerm`, `StressDriftTerm`, and `AdvectionTerm` in divergence
  form via `setState()` copies: `Q*` (eV) constant/`x`/`t`/`T` callable with the uniform-`T` warning, `z` plus potential (V)
  constant/`x`/`t`/`T` callable with the uniform-potential warning, `V_H` (m3/mol) plus supplied `σ_h` (Pa, positive in tension)
  with zero-`V_H`/uniform-stress warnings and the no-mechanics note, and advection with a
  **Time callable**/**Spatial expression**/**Uploaded function** picker (`velocityMagnitude` feeds the `Pe = |v|h/D` advisory,
  zero-velocity warnings, `OutflowBC` outlet hint through the shared dialog builder).
- Mesh tab ingestion (`MeshTab`): `MeshFromXDMF` panel (volume/facet files, `Grid` vs `mesh`/`mesh_tags` tag toggle, subdomain `id`
  must equal tag values, no-locator note) and DOLFINx `Mesh` panel (external variable, locator vocabulary `x-le`/`x-ge`/`x-eq`/`x-between`/
  `isclose` with the single-bare-claims-all fallback, `regionLinks` sorted-selector audit with CAD role display, disconnected `Mesh1D`
  blocks with gap-coupling pointer); `coordinate_system` and mesh dimension on every mesh kind. Panel-width container queries collapse
  tab and action labels to icon-only (tooltips keep labels).
- Scoped AI authoring (`nuke.festim.preview*Change`/`apply*Change` plus the generic `previewFestimChange`/`applyFestimChange`
  and `previewScopedChange`/`applyScopedChange` pairs) stores `FestimChangeProposalService` proposals for the original six scopes
  (materials, species, boundaryConditions, settings, mesh, enclosures) and the adapter-owned scopes (sources, initialConditions,
  temperature, heatProblem, coupledProblem, driftTerms, interfaces, manifolds, exports). `festim-scope-adapters.ts` owns one
  read/write/build adapter per added scope; previews validate with `validateFestimState` over the candidate, reject stale
  snapshots and cross-domain proposals, applies write only the scoped slice via `setState()`, and register scoped undo via
  `NukeUndoService`. The legacy generic pair refuses the added scopes, and manifolds never create subdomains. The model never
  authors raw `model.py`/shell. Finding fixes use `suggestFindingFix`/`applyFindingFix` with the same scope/stale/undo path;
  `explainFinding`, `summarizeRun`, and `compareRuns` are read-only. Finding-fix previews and insights are MCP-read-only;
  apply is never MCP. See `docs/dev/ai-capabilities.md`.
- Results AI review (`FestimAiReviewService`, `ai-review-panel.tsx`, `ai-insight-dialog.tsx`): a FESTIM adapter over
  nuke-essentials `NukeChangeSetReview`; pending finding fixes and generic scoped-change previews keep confirmation-gated Apply,
  non-writing Cancel, and in-session undo. Apply routes by proposal kind. Fix with AI prefers `NUKE_AI_PROMPT_COMMAND` with the
  deprecated FESTIM alias fallback. See `docs/dev/ai-capabilities.md`.
- Prompt actions (`src/browser/capabilities/festim-prompt-actions.ts`) register the FESTIM fix/explain/run/create actions
  (including **Preview a run or sweep plan**) with context and capability requirements and no command target;
  `FestimAiReviewService` resolves and executes only the neutral chat command, and the dashboard renders shared
  `NukeAskAiButton`/`NukeAskAiMenu` controls. See `docs/dev/ai-capabilities.md`.
- UI context (`FestimUiContextService`, `FestimContextContribution`) publishes `activeExtension`, `activeDocument`, tab,
  path, bounded selection, run, and validation state. Unsaved projects omit `activeDocument` (the neutral shape needs a
  path) while still reporting `hasFestimCase`. See `docs/dev/ai-capabilities.md`.
- Project templates (`src/common/project-templates.ts`) are pure `buildFestimProjectTemplate` starters (1D TDS, permeation
  barrier, ARC blanket, ARC blanket sector 3D, simple permeation, heat transfer, pumped interspace, advection-diffusion, microstructure 2D, 3D
  layered component, 3D monoblock, first-wall tile benchmark) pinned with `FESTIM_TEMPLATE_REF`; the starters open validated.
  `templateMeshDirectory` maps the heat and advection-diffusion cards to `festim-meshes/unit-square-2d`, the microstructure
  card to `festim-meshes/microstructure-2d`, and the 3D cards to their mesh directories; `templateRequiresBundledMesh` gates
  materialization for all of them. The benchmark is a 20 s outgassing case with a committed
  inventory reference checked by the opt-in full-profile e2e at 2%; the picker marks it with a `Benchmark` badge. The 3D
  layered component and benchmark share `src/common/cad-component-3d-mesh.ts`; the task 08 monoblock uses
  `src/common/monoblock-3d-mesh.ts`; the ARC blanket sector uses `src/common/arc-blanket-sector-mesh.ts` from
  `resources/arc-blanket-sector/` (Paramak 10° FLiBe blanket); the heat and advection-diffusion cards share `src/common/unit-square-2d-mesh.ts`; the
  microstructure card embeds `src/common/microstructure-2d-mesh.ts` from `resources/microstructure-2d/` (six-grain Voronoi,
  volume tags 1/2, facet tags 1/2). The `widgets/new-project/` picker
  adds a blank card, editable parameters, and the gallery; the dialog fixes its height and scrolls the card
  gallery internally so Parameters, Preview, and Create stay visible. `src/common/new-project.ts` owns the pure
  `buildNewProjectState`/`NewProjectRequest` builder shared by the picker and the AI capabilities.
- TDS starter (`tds-1d`): workshop two-trap tungsten case with implicit empty sites (ids 4/5), two Arrhenius reactions,
  a Gaussian `ufl.conditional` implant, an expression temperature, three inventories, two surface fluxes, and three
  milestone profiles. Both generators resolve implicit reaction ids, emit multi-reactant lists, and register volume and
  surface subdomains on the hydrogen problem; `maxStepsize` stays the constant 0.5 instead of the workshop's `None`
  branch. See `docs/user/getting-started.md` and `docs/dev/state-model.md`.
- Pumped interspace (`pumped-interspace`): two disconnected 60-point 1D tungsten blocks across an H2 gap, two surface-reaction BCs on
  the inner faces, and an enclosure with an editable pump opening (speed 0 is the no-pump baseline). Exports are `GasPressure`,
  per-membrane `Profile1D`, and per-membrane `TotalVolume`; the opt-in e2e compares the pumped and no-pump runs.
- Heat transfer (`heat-transfer`): heat-only steady 2D case on the bundled unit square with volume 1 and four surface tags
  (bottom 1, top 2, left 3, right 4). Callable conductivity `3 + 0.1 T`, a volumetric source, a fixed-temperature left side,
  two convective `HeatFluxBC` entries on bottom/top, an incoming right flux, and `TemperatureExport` to `temperature.vtkhdf`;
  both generators use `heatProblem[0].settings` and emit the heat model as `model.py`. The opt-in heat-only e2e checks the field.
- Advection-diffusion (`advection-diffusion`): steady 2D unit-square case with mobile H, fixed inlet on the left, zero top/bottom,
  an `OutflowBC` on the right, and the workshop's parabolic channel velocity (centerline speed parameter, zero at the walls) authored
  as a static spatial expression. Both generators build a degree-2 vector `fem.Function` on the model mesh for `AdvectionTerm`; the
  constant vector literal (`[0.001, 0.0]`) stays available through the Drift tab. Uploaded vector checkpoints are read on the model mesh; a
  same-mesh CFD import supplies one. The opt-in e2e runs both velocity paths and checks the field.
- Project creation/import capabilities (`src/browser/capabilities/festim-project-capabilities.ts`): `nuke.festim.createProject`
  validates the `.nuke-festim` target, refuses a dirty project, materializes the bundled mesh, saves through the backend,
  and adopts only after `{ success: true }`; `nuke.festim.importCadMesh` (same id as the neutral command in a separate
  registry) imports a handoff or manifest as a saved project or an unsaved scaffold. Both are confirmed writes, never
  undoable or MCP. Shared path/materialization/adoption helpers live in `src/browser/festim-project-support.ts`.
- TDS fitting (`python/tds_fitting.py`, `tabs/fit-dialog.tsx`, `tabs/fit-parameters.ts`, protocol `fitCase`/`fitCaseProgress`):
  numeric allow-list only; time/temperature objective; serial normalized Nelder-Mead with a budget and penalty; `fits/<timestamp>/` artifacts;
  progress streams through JSON lines and `cancelJob`; apply builds a deep-copied unsaved case (never mutates the original). See `docs/user/tds-fitting.md`.
- Optional material library (`python/htm_service.py`, `src/common/htm-material.ts`, `tabs/htm-material-dialog.tsx`): lazy
  `h_transport_materials` import with a structured missing-package result, per-process catalog cache, `list`/`properties`/`card`
  operations, canonical units (m²/s, eV, m⁻³ Pa⁻⁰·⁵ or m⁻³ Pa⁻¹) with upstream units/citations retained, and an ambiguity refusal
  instead of averaging; **Browse h_transport_materials** requires explicit **Use values** before writing a card. The curated
  `FUSION_LIBRARY` stays the offline default. Packages: `h_transport_materials` is an optional pip-only `health` entry.
  See `docs/dev/python-backends.md` and `docs/user/simulation-dashboard.md`.
- `nuke.festim.createProjectFromCad` (confirmed write) calls `nuke.cad.meshForFestim` by command id, then builds/saves/adopts
  the scaffold. Mesh failure creates nothing; a save failure after the mesh reports the written handoff and keeps the previous
  project. It refuses a dirty project and a dirty focused CAD document unless `saveDirty`; never atomic, undoable, or MCP.

## Work Guidance

- Follow repo style: 4-space indent, single quotes, no trailing commas. New source files carry the
  BSD-2-Clause header.
- Depend on published `lib/` APIs of other extensions via the package name; never import from another
  extension's `src/`.
- Keep widgets and services small and composable; register everything through the module files, not
  ad-hoc singletons.
- Never cite `.research/`, phase IDs, feature IDs, briefs, or roadmaps in tracked files; describe the
  stable contract instead.

## Verification

```bash
npx lerna run build --scope festim-studio
npx vitest run extensions/festim-studio
npx playwright test tests/ui/a11y-festim.spec.ts
```

## Child NAD Index

- None.
