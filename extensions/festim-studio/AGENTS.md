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
  Quick Start guide (inside tab content; Results has its own run guide). See `docs/user/getting-started.md`.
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
  both, plus a button that runs nuke-cad's `Mesh for FESTIM`. The 3D starter embeds its bundled mesh in
  `src/common/cad-component-3d-mesh.ts` (generated from `resources/cad-component-3d/`) and materializes it with `FileService`,
  so it works before an environment is selected. The AI capability shares that materialization helper and validates volume,
  facet, and manifest paths against the workspace.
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
  `healthCheck` (`HealthCheckRequest` / `HealthCheckResult`), and `previewOpenMcHandoff` /
  `applyOpenMcHandoff` (`OpenMcHandoff*Request` / `*Result`). The apply result carries the updated
  `FestimState` written to the patched copy. Codegen reports skipped sections (`FestimCodegenReport`),
  never silently dropping them.
- OpenMC handoff: `nuke.festim.openMcHandoff` opens `tabs/openmc-handoff-dialog.tsx` from Sources → **From OpenMC**,
  the Command Palette, or OpenMC Studio's **Send to FESTIM**; preview returns descriptors + patch, apply writes
  `model.py` + `<stem>.patched.nuke-festim` and adopts the returned state. Uniform per-volume means stay the default;
  **Spatial (same mesh)** turns one unstructured mesh-filter tally on a Cartesian `MeshFromXDMF` case into a DG0
  `read_function_from_file` source checkpoint with explicit source rate/scale/unit and centroid/vertex proof. Structured
  or mismatched meshes fall back to uniform without interpolation. NukeAI exposes preview/apply (apply never MCP).
  See `docs/user/openmc-handoff.md`.
- Python requirements live in `src/common/packages.json` (single source of truth, groups `core` and
  `health`). `festim >=2.2,<2.3` is a required conda dependency with `minVersion: "2.2"` and
  `maxVersion: "2.3"`; shared entries (`h5py`, `meshio`, `numpy`, `mpi4py`) match `nuke-core`'s
  `package-registry.json` spec-for-spec; FEniCSx support is a conda range (`fenics-dolfinx >=0.8,<0.12`), never version-string parsed in TypeScript. The MPI `h5py` build requirement for the field-file writer is recorded in `applications/docker/environment.yml` comments.
- Python export (`src/browser/script-generator/python-exporter.ts`) is pure
  (`FestimPythonExporter.generate(request | state)`): it emits the faithful header
  (`import festim as F`) and every authored section in fixed order (mesh, subdomains,
  materials, species, reactions, sources/initial conditions, boundary conditions,
  temperature/heat, drift, enclosures/interfaces, settings, exports). Volumes are
  constructed with `material=None` and bound after the material section; `python/festim_service.py`
  carries the run-path mirror, so change both generators together and validate on the full profile.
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
- Run history/comparison (`tabs/run-comparison.ts`): successful runs append one export-summary entry (cap 20, no
  paths) and `compareRuns` reports delta/relative change, flags `|relative| > 5%`, and keeps missing rows visible.
  Results labels runs inline and clears behind a confirmation; remesh/rerun stays manual. See `docs/dev/state-model.md`.
- Conservation/report (`tabs/conservation.ts`, `tabs/run-report.ts`, pure): `residual = ΔN + ∫J_out dt` from
  `TotalVolume` and a trapezoidal `SurfaceFlux` integral; `checked` needs both exports, full coverage, and no
  sources/traps/reactions. Missing/malformed terms stay explicit; `<project>-report.md|json` uses basenames only.
- Run observability/queue/sweeps (`tabs/run-progress.ts`, `run-queue.ts`, `sweep-plan.ts`, pure): Results parses the log
  tail for step/time/dt/Newton/residual/elapsed/ETA, queues up to eight sequential local runs, and plans bounded scalar
  sweeps with per-run folders. Queue state is in-memory; Results stays mounted while rows exist, and no new solver RPC
  or remote execution is introduced. See `docs/dev/state-model.md`.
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
  zero-`V_H` and uniform-stress warnings, no `fem.Function` upload), `AdvectionTerm` (`VelocityField` exactly-`("t",)` guard,
  deprecated `advection_terms` accepted with warning), divergence-form + `Pe = |v|h/D` advisory, `OutflowBC` outlet hint;
  checkpoint fields (`filename`, `name`, `timestamp`, `mesh`, `backend` `adios2|h5py`, `family`/`order`) map to
  `read_function_from_file` (viz-format read-back refused by dofmap); solver logs (`INFO`/`DEBUG`) map to the
  troubleshooting playbook (`FESTIM_TROUBLESHOOTING`).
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
  counts, reaction inventory, heat/coupled presence) and triage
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
  quantities/fields, reaction rates, and field formats (`GasPressure` disabled); `ResultsTab` runs/previews only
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
- Drift tab (`DriftTab`) authors `SoretTerm`, `ElectromigrationTerm`, `StressDriftTerm`, and `AdvectionTerm` in divergence form via `setState()` copies:
  `Q*` (eV) constant/`x`/`t`/`T` callable with the uniform-`T` warning, `z` plus potential (V) constant/`x`/`t`/`T` callable with the
  uniform-potential warning, `V_H` (m3/mol) plus supplied `σ_h` (Pa, positive in tension) with zero-`V_H`/uniform-stress warnings and
  the no-mechanics note, and advection with `fem.Function` upload or exactly-`("t",)` velocity callable (`velocityMagnitude` feeds the
  `Pe = |v|h/D` advisory, zero-velocity warnings, `OutflowBC` outlet hint through the shared dialog builder).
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
- Project templates (`src/common/project-templates.ts`) are pure `buildFestimProjectTemplate` starters (1D TDS, monoblock
  permeation, ARC blanket, permeator probe, 3D layered component, first-wall tile benchmark) pinned with `FESTIM_TEMPLATE_REF`;
  the starters open validated and the 3D pair embeds its bundled XDMF mesh. The benchmark is a 20 s outgassing case with a
  committed inventory reference checked by the opt-in full-profile e2e at 2%; the picker marks it with a `Benchmark` badge.
  The 3D cards write the bundled `src/common/cad-component-3d-mesh.ts` pair with `FileService`; the `widgets/new-project/`
  picker adds a blank card, editable parameters, and the gallery. `src/common/new-project.ts` owns the pure
  `buildNewProjectState`/`NewProjectRequest` builder shared by the picker and the AI capabilities.
- Project creation/import capabilities (`src/browser/capabilities/festim-project-capabilities.ts`): `nuke.festim.createProject`
  validates the `.nuke-festim` target, refuses a dirty project, materializes the bundled 3D mesh, saves through the backend,
  and adopts only after `{ success: true }`; `nuke.festim.importCadMesh` (same id as the neutral command in a separate
  registry) imports a handoff or manifest as a saved project or an unsaved scaffold. Both are confirmed writes, never
  undoable or MCP. Shared path/materialization/adoption helpers live in `src/browser/festim-project-support.ts`.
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
- Never cite `.planning/`, phase IDs, feature IDs, briefs, or roadmaps in tracked files; describe the
  stable contract instead.

## Verification

```bash
npx lerna run build --scope festim-studio
npx vitest run extensions/festim-studio
npx playwright test tests/ui/a11y-festim.spec.ts
```

## Child NAD Index

- None.
