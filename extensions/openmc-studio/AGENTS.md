# OpenMC Studio

## Purpose

No-code graphical workspace for OpenMC neutron transport inside NukeIDE: dashboard, CSG builder, DAGMC editor, tallies,
optimization, XML round-trip, and runner.
See `docs/dev/index.md` for the developer-doc map and `docs/dev/architecture.md` for the layer diagram.

## Ownership

All files under `extensions/openmc-studio/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- CAD/DAGMC graveyard: `cad_conversion` auto-creates `mat:graveyard` unless `--no-graveyard`; `dagmc_editor_service.py` offers
  `detect_graveyard` / `create_graveyard_box` (preferred) / `tag_graveyard`, and `refacet` re-creates it. See `docs/dev/python-backends.md`.
- Depletion DAGMC sync + volumes: `run_depletion.py` syncs DAGMC universes (`init_lib` → `sync_dagmc_universes` → `finalize_lib`)
  before `CoupledOperator`, and depletable materials must carry `VOLUMES`. See `docs/dev/python-backends.md`.
- Python requirements live in `src/common/packages.json`; the supported OpenMC line is `>=0.15.3,<0.17` with
  `minVersion`/`maxVersion` (newer manual installs warn but remain usable). Mirror the range in
  `applications/docker/environment.yml` and bump it with the OpenMC API audit.
- `openmc` binary resolution is 4-step: `$OPENMC_ROOT/bin/openmc`, `PATH` (with env dirs prepended), beside the selected Python,
  sibling `bin/`/`Scripts`. See `src/node/openmc-runner-service.ts` and `docs/dev/architecture.md`.
- Runner output: 1 MB in-memory tail cap, batched client streaming (200 ms / 256 KB), and a 3 s mover shifting `tracks*.h5` /
  `particle_*.h5` into `tracks/`/`particles/` (replace-on-collision, only track moves logged). See `docs/dev/architecture.md`.
- Runtime launch: `settings.threads` → `openmc -s N` per rank and `settings.mpi` → `mpirun -np N [--host ...]`; neither is
  written to XML/Python. CMFD forwards `lib.init` args; depletion uses `OMP_NUM_THREADS`; 0.16-only fields are probed.
  See `docs/dev/python-backends.md`.
- XS/chain precedence for runs: explicit preferences (`nuke.openmcCrossSections`, `nuke.openmcChainFile`) beat `OPENMC_CROSS_SECTIONS` /
  `OPENMC_CHAIN_FILE` env vars, which beat OpenMC defaults. See `docs/dev/rpc-protocols.md`.
- Watcher excludes: `OpenMCStateManager` adds the effective output dir to `files.watcherExclude` via pure `computeOutputWatcherExcludes`
  (dedicated dir excluded wholesale; project-dir output excludes only `particles/**`/`tracks/**`). See `docs/dev/state-model.md`.
- Surface boundary is emitted ONLY when `OpenMCSurface.boundary` is set; unset means OpenMC transmission default and interior surfaces
  must stay unset. Cells must fully bound the geometry. See `docs/dev/xml-generation.md`.
- Lattices mirror OpenMC arrays: rect `[z][y][x]` (row 0 top, x fastest), hex `[z][ring][theta]` (ring 0 outermost, theta
  clockwise), emitted as `<lattice>`/`<hex_lattice>` in `_repr_axial_slice_x/_y` order. Root is always universe 0; lattice/universe
  IDs share the fill namespace. Periodic pairs are reciprocal planes, albedo only on reflective/periodic/white.
  See `docs/dev/state-model.md`.
- Depletion `<depletion>` block: `settings.xml` ↔ runner `checkDepletionEnabled` ↔ `run_depletion.py` args stay in lockstep; advanced
  fields (substeps, keff search, external rates, continuation) are driver-only and XML export warns. 0.16-only APIs are capability-probed
  by introspection; coupled is CE-only, MG depletion is Independent-operator only, macroscopic materials never deplete (`validateState` +
  pre-import driver guards, clean `DepletionConfigError` JSON). See `docs/dev/xml-generation.md` and `docs/dev/python-backends.md`.
- Random-ray / multi-group: `energyMode` + canonical `settings.mgxsLibrary` (resolved via `resolveMgxsLibrary`, never read raw);
  DAGMC random ray requires multi-group + `nuclideWiseMgxs` (no macroscopic); version skew handled by probed `OpenMCCompat`, never version
  parsing; `generate_mgxs.py` wraps `convert_to_multigroup` / `convert_to_random_ray`. See `docs/dev/xml-generation.md`.
- CE ↔ MG conversion uses pure `computeMgConversion` / `computeMgRevert` with the pre-conversion snapshot in `metadata.mgBackup`; revert
  strips `macroscopic` explicitly (`macroscopic: undefined`) for the shallow-merge state manager. See `docs/dev/state-model.md`.
- Materials: `macroscopic: { name }` emits real `<macroscopic/>` (never with `ncrystalCfg`/sab); `ncrystalCfg` emits `<material cfg="...">`
  and exports via `Material.from_ncrystal` (`ncrystal` package optional). See `docs/dev/state-model.md`.
- Shutdown dose (R2S/D1S) is driver-only: `state.shutdownDose` never enters settings.xml/tallies.xml; `run_r2s.py`/`run_d1s.py`
  take JSON + generated XML, stream `@@NUKE_PROGRESS@@`, and write `r2s_summary.json`/`d1s_summary.json`. `cell.volume` is the only
  model field it needs and round-trips through geometry.xml. See `docs/dev/shutdown-dose.md`.
- Project templates live in `src/common/project-templates.ts` (one pure `buildProjectTemplate` builder returning `OpenMCState`);
  the New Project picker, backend `getTemplates`/`applyTemplate`, and tests share it. The picker fixes its height
  and scrolls the card gallery internally so Parameters, Preview, and Create stay visible. New projects open the dashboard on the
  Simulation tab. See `docs/user/project-management.md` and `docs/dev/state-model.md`.
- XML import returns an `XMLImportReport` (`imported` counts, `ignored`, `needsAttention`) and every parse warning is classified
  into it; unsupported constructs are reported, never silently dropped. DAGMC `<dagmc_universe>` preserves the filename only;
  mesh metadata is loaded by the DAGMC Editor. `docs/user/coverage.md` is the user-facing support matrix; update it with each
  feature and keep `docs/user/index.md`/`simulation-dashboard.md` free of full-coverage claims. See `docs/dev/xml-generation.md`.
- NukeAI capabilities live in `src/browser/capabilities/`: project/run/settings in `openmc-capabilities.ts`, material edits in
  `openmc-material-capabilities.ts`, tally edits in `openmc-tally-capabilities.ts`, project creation and metadata
  preview/apply in `openmc-project-capabilities.ts`, Python export in `openmc-script-capabilities.ts`, DAGMC volume-material edits in
  `openmc-dagmc-capabilities.ts`, CSG authoring in `openmc-geometry-capabilities.ts` (pure reducer in
  `src/common/geometry-edit.ts`), finding fixes in `openmc-finding-capabilities.ts`, and read inventories in
  `openmc-catalog-capabilities.ts`; they orchestrate existing state, XML, environment, and runner services instead of
  reimplementing XML or run logic. The material, tally, and geometry summaries are the read side of the edit flows:
  they expose the ids, DAGMC volume assignments, and CSG issues and never call the backend. See `docs/dev/ai-capabilities.md`.
- `OpenMCChangeProposalService` (`src/browser/capabilities/openmc-change-proposal-service.ts`) stores scoped in-memory proposals
  (`settings`, `materials`, `tallies`, `project`, `geometry`, `dagmc`, `sources`); apply capabilities reject a proposal from another
  scope. Proposals carry a `kind` (`scoped-change` or `finding-fix`) plus a bounded finding snapshot and validation provenance; the
  service exposes `all()` newest-first and `onDidChange`, with max 20, a 10-minute TTL, and cloned snapshots.
  `previewSettings`/`applySettings` use the `settings` scope, and apply registers a session undo that restores only the changed paths.
  `previewProjectMetadata`/`applyProjectMetadata` edit only
  `metadata.name`/`description`/`author` through a `project` proposal; version, created, modified, and `mgBackup` are
  read-only, and undo restores only the changed fields. `nuke.openmc.summarizeSettings` is the read side of the settings
  flow: it returns the run mode and every supported path value (`null` when unset). Edits cover run controls, `output.*`,
  `cutoff.*`, and `kinetics.*`; nested writes keep unrelated keys, `ifpNGenerations` must not exceed `run.inactive`, and
  enabling kinetics requires the dashboard-generated IFP tallies to exist. Apply re-runs cross-field checks.
  `nuke.openmc.summarizeSources`/`previewSourceChange`/`applySourceChange` author independent sources on a fixed-source
  run only through a `sources` proposal; file/compiled/mesh/tokamak sources stay read-only, indexes come from the
  summary, and undo restores the previous source list. See `docs/dev/ai-capabilities.md`.
- `nuke.openmc.previewMaterialChange`/`applyMaterialChange` add, update, or remove materials through a `materials` proposal;
  ids/macroscopic/CAD provenance are read-only, adds need unique names, and undo restores only changed materials.
- `nuke.openmc.previewTallyChange`/`applyTallyChange` add, update, or remove tallies through a `tallies` proposal; scores must be
  catalog names or numeric MT values, and filters/triggers/derivatives are preserved and not editable.
- `nuke.openmc.diagnoseProject` / `diagnoseRun` are read-only: project diagnosis aggregates validation, environment, cross-section,
  and DAGMC findings; run diagnosis triages an active run's log tail. Findings cap at 20 with `findings-truncated`, and validation
  issue paths are preserved when the source issue carries one.
- `nuke.openmc.explainFinding` re-reads project diagnostics or the active run log and matches by code, path, then exact message; it
  reports bounded cause/suggestion/scope/affected and available codes when unmatched. `suggestFindingFix` maps a project finding to
  materials/tallies/settings/sources/geometry/DAGMC/metadata, derives only deterministic edits, validates the full candidate, and
  stores a `finding-fix` proposal. `applyFindingFix` is confirmed, undoable, never MCP, and delegates to the scope apply capability;
  run-log, depletion, environment/log, and `dagmc-missing` findings are unsupported.
- `OpenMCUiContextService` holds bounded per-surface UI context (tab, `openmc://` path, at most 20 id/label selections, run state,
  validation counts, saved document); the dashboard publishes run/validation, the CSG/DAGMC/tally surfaces publish tab/selection, and the
  comparison publishes its loaded statepoint paths. `OpenMCContextContribution` always publishes `activeOpenmcProject` and adds the neutral
  fields only for the active OpenMC widget.
- `nuke.openmc.previewSetupPlan`/`applySetupPlan` plan settings/sources/materials/tallies through `NukePlanService`; one section per scope,
  never geometry/DAGMC/project/run/creation/import/export. Preview validates the full candidate; apply re-checks drift/validation, delegates
  to scoped applies, and returns one plan-level undo only on full success.
  Apply is confirmed, undoable, never MCP; partial/rollback is explicit.
- Prompt actions (`src/browser/capabilities/openmc-prompt-actions.ts`) register fix/explain/setup/create/run actions with read-only
  capability and context preconditions and no command target; `OpenMCAiAskService` resolves them, executes only `NUKE_AI_PROMPT_COMMAND`,
  and starts finding-specific chats. `OpenMCAiReviewService` maps the shared proposal/plan stores onto `NukeChangeSetReview`/
  `NukePlanReview`: confirmation-gated apply through the matching capability, non-writing cancel, plan applies already in `NukeChangeHistory`,
  and proposal applies recorded with domain `openmc`. See `docs/dev/ai-capabilities.md`.
- The dashboard header, simulation validation rows, CSG banner, DAGMC editor, tally configurator, and comparison header render shared
  `NukeAskAiButton`/`NukeAskAiMenu` controls; the Simulation tab hosts the AI review panel and per-finding Explain/Fix with AI actions.
  Every control hides without the generic prompt command, and the review panel is the shared surface for finding fixes and setup plans.
- The Simulation tab starts with an Environment card backed by `OpenMCEnvironmentService`: it shows the Nuke Core–selected
  interpreter and OpenMC version, opens the environment quick pick, and installs missing packages. The Simulation tab's
  Run button stays disabled until the environment probe passes. See `docs/user/simulation-dashboard.md`.
- The Simulation dashboard validation/run toolbar renders `openmc.validation` / `openmc.run` actions from nuke-core's neutral
  context-action registry; missing commands are omitted. The DAGMC Editor header renders `visualizer.dagmc` actions through
  the shared `NukeActionMenu` (Diagnose Statepoint only after a statepoint loads); both surfaces keep the commands enabled
  and let their existing preflight warnings explain missing state. Simulation Comparison statepoint cards and the tally detail header show
  **Send to FESTIM** only when the `nuke.festim.openMcHandoff` command is registered; `contributions/festim-handoff.ts` owns the command id
  and argument builder, never a FESTIM import. `contributions/openfoam-handoff.ts` does the same for **Send to OpenFOAM Studio**
  (`nuke.openmc.sendToOpenFoam` → `nuke.openfoam.openHandoff`) with the statepoint, model directory, and optional OpenMC project path.
  See `nuke-core/docs/dev/context-actions.md`.

## Work Guidance

- Meshes/sources/bounds: `getSettingsMeshIds` is the single settings-level mesh inventory (emitted once, skipped in tallies.xml); five
  mesh types (regular/rectilinear/cylindrical/spherical/unstructured) round-trip through schema, XML, and Python with project-relative
  unstructured paths; `mesh` sources need exactly `n_elements` sub-sources (independent `mesh` spatial is a separate single-energy
  model); `tokamak` sources need 0.16.0+ (`muir` serializes lossy as `normal`); shared bounding-box logic lives in `geometry-bounds.ts`.
  See `docs/dev/state-model.md` and `docs/dev/xml-generation.md`.
- Mesh-filter transforms: `meshTranslation` emits for `mesh`/`meshsurface`; `meshRotation` (intrinsic Tait-Bryan degrees) is 0.16.0+
  gated by the probed `OpenMCCompat.meshFilterRotation`, omitted with a warning otherwise. See `docs/dev/xml-generation.md`.
- Source distributions use one `OpenMCUnivariate` model and editor (`common/source-utils.ts`, `tabs/settings/source-distributions.tsx`)
  for energy, time, spatial coordinates, mu/phi, and nested mixtures; XML/Python import+export must stay symmetric. `Legendre` and
  tabular `ignore_negative` are deliberately absent; decay spectra are 0.16-gated by `OpenMCCompat.decaySpectrum`.
- Source bias lives on distributions (`energy.bias`, isotropic `angle.bias`, point-cloud/mesh `spatial.bias`); continuous bias
  nests a same-support distribution, Discrete/Mixture use probability arrays, and `varianceReduction.sourceBiasing` is load-migrated
  only. It is 0.16-gated by `OpenMCCompat.sourceBias` (XML/Python strip it when unsupported). Point-cloud/mesh array bias serializes
  for Python but is rejected by the 0.16 XML transport reader. See `docs/dev/state-model.md`.
- Weight windows are a list: one `<weight_windows id="...">` per set plus `<weight_windows_file>`, `<weight_windows_on>`, and
  `<weight_window_checkpoints>`; UFS emits `<ufs_mesh>` on a regular mesh. A file loads in addition to sets. Weight windows and
  generators accept neutron/photon only; other imported values clamp to neutron with a warning. See `docs/dev/xml-generation.md`.
- Particles use one `src/common/particle-types.ts` model (`{ name, pdg }`) for source `particle`, tally `particle`/`particleproduction`
  bins, and weight windows; XML/Python emit canonical names, import accepts names/GNDS/`pdg:<n>`, and particles beyond the 0.15.3 set
  are gated by `OpenMCCompat.generalizedParticles`. See `docs/dev/state-model.md`.
- Shared widget CSS: `widgets/shared/openmc-widget.css` is the opt-in design system (root gets `openmc-widget` class, accent
  `--theia-focusBorder`, Theia vars only). The particle selector styles, including the custom-PDG field, additionally cover
  `.tally-configurator-container` because that widget does not opt into `.openmc-widget`; keep that scope when reusing
  them. Dashboard tabs are `DashboardTabContribution`s; new scalar settings belong in the Advanced section
  (`advanced-section.tsx`). See `docs/dev/widget-patterns.md` and `docs/dev/adding-a-widget.md`.
- Domain chrome uses `codicon-openmc-*` masks from `src/browser/icons/openmc-icon-classes.css`. Nuke Tools uses the
  official monochrome OpenMC mark at reduced opacity. See `docs/dev/widget-patterns.md`.
- The Simulation Dashboard and DAGMC Editor each use one header NukeAI menu for their actions. See `docs/dev/ai-capabilities.md`.
- The dashboard menu keeps **Ask About Context** available when NukeAI is installed, including without an active project.
- The Simulation Dashboard shows templates, project open, and XML import on its landing page until a project is active.
  See `docs/dev/widget-patterns.md`.
- Hover labels use the shared nuke-essentials `Tooltip`, never native
  `title` attributes. Widget roots set `container-type: inline-size`, narrow layouts use `@container` (tab labels collapse
  to icon-only, headers wrap, tables scroll), never viewport-only breakpoints.
- `OpenMCToolsContribution` owns Nuke Tools shortcuts for the selected OpenMC surface and switches them when a model is loaded.
  Saving and validation support unsaved models. See `../nuke-core/docs/dev/tools-sidebar.md`.
- Tally model: extend `scores-catalog.ts` / `filters-catalog.ts`, not the components; per-tally `triggers` auto-emit run-level
  `<trigger><active>true</active>`; `derivative` perturbs a material only (top-level `<derivative>`, tally references by ID).
  See `docs/dev/xml-generation.md`.
  Structured `cellinstance`/`meshmaterial` pairs use `tally-filter-utils.ts` for one ordered flatten/import path; `reaction` and
  `particleproduction` are 0.16-gated by `OpenMCCompat.reactionFilter`/`particleProductionFilter`. See `docs/dev/xml-generation.md`.
- Tally output: `multiplyDensity` (default true) and `higherMoments` are XML-representable; `sparse`/`with_batch_statistics` are
  Python/statepoint analysis options with no UI control. Random ray filters are restricted to the upstream allow-list
  (`cell`, `cellinstance`, `distribcell`, `energy`, `material`, `mesh`, `universe`). See `docs/dev/xml-generation.md`.
- Derived tallies are analysis-only (`state.derivedTallies`, pure model in `common/derived-tallies.ts`): never emit to XML/Python;
  evaluate with `python/derive_tallies.py` against a statepoint, keeping same-filter-type/different-bin shapes an explicit error.
  The statepoint viewer reads the sibling `.nuke-openmc` definitions and resolves this script; see `docs/dev/state-model.md`.
- CSG builder geometry edits use the pure `geometry-editor.ts` helpers and `geometry-state.ts` transitions; the validation banner and
  run readiness both render `validateGeometryModel` (never a second rule set). See `docs/dev/widget-patterns.md`.
- Kinetics / CMFD: IFP tallies auto-append from `settings.kinetics` and re-derive on import (idempotent); CMFD is C-API-only (no
  settings.xml element) via `generateCmfdCodeLines` + `run_cmfd.py`, and depletion wins when both are set. See `docs/dev/xml-generation.md`.
- Preferences stay minimal: only `openmcStudio.lastMgxsWorkDir` is a preference; MGXS-generator / volume-calc / chain-builder /
  MG-conversion form values are session-scoped, sweeps/depletion/plots are project state. See `docs/dev/widget-patterns.md`.
- Native Plotting: `generate_plots.py` owns `plots.xml` (UI XML generation passes `plots: false`), stale plot outputs are
  removed before rendering, the first plot is auto-selected after a project load or deletion, and solid ray-trace plots
  default to all-opaque domains so they never render a blank scene. Appearance (background/mask/overlaps) follows the
  support matrix in `src/common/plot-appearance.ts`; voxel ignores display colors, overlaps are slice-only, and
  `mask.components` is the visible selection (XML emits the hidden complement). Builds without libpng emit PPM, converted
  to PNG. See `docs/user/native-plotting.md` and `docs/dev/widget-patterns.md`.
- Assets + nuke-cad seam: `dagmcFile`, `dagmcInfo.filePath`, and relative `mgxsLibrary` resolve against
  `XMLGenerationRequest.projectDirectory`;
  `openmc.project.importNukeCAD` loads `.h5m` + sibling `.regions.json` into placeholder materials reusing the DAGMC machinery.
  See `docs/dev/rpc-protocols.md` and `docs/dev/xml-generation.md`.
- Keep the graphical model and OpenMC XML in sync through the round-trip modules; no one-way generators. TS/DI/RPC/CSS/test layout
  follows parent `extensions/AGENTS.md`; Python style, subprocess, and coverage rules follow root `AGENTS.md`.

## Verification

```bash
yarn test:python     # from repo root; runs this extension's pytest suite
npx lerna run build --scope openmc-studio
npx vitest run extensions/openmc-studio
```

## Child NAD Index

- None (developer guides live under `docs/dev/`, indexed by `docs/dev/index.md`).
