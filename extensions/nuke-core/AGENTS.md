# Nuke Core

## Purpose

Foundation extension for NukeIDE: shared Theia services, the Python environment subsystem, global commands, and the Nuke Tools sidebar that aggregates commands from every extension.

## Ownership

All files under `extensions/nuke-core/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- TypeScript side follows `extensions/AGENTS.md`: `src/browser/`, `src/node/`, `src/common/`, wired by `nuke-core-frontend-module.ts` / `nuke-core-backend-module.ts`. There is no Python backend in this extension — environment discovery, health checks, and package-install command preparation are pure TypeScript services that spawn the user's Python.
- `src/common/nuke-core-protocol.ts` owns the `PackageDependency` schema (detection fields + structured install specs: `pipSpec`/`pipArgs`/`condaSpec`/`condaOnly`/`channels`/`extraIndexUrl`; `installCommand` is deprecated hint-only). `src/node/services/dependency-install-planner.ts` holds the pure `buildDependencyInstallPlan` routing (conda env + `condaOnly`/`condaSpec` → conda batch, else pip groups per index/args signature), and `PackageService.prepareDependencyInstallCommands` turns the plan into terminal commands (RPC + browser delegate on `NukeCoreService`); `EnvironmentActionsHelper.ensurePackages` executes the plan groups sequentially.
- `src/common/package-registry.json` is the canonical install-spec source for Python packages shared by the extension `packages.json` files (nuke-cad, nuke-visualizer, openmc-studio, nuke-notebook, nuke-python); `package-registry.test.ts` (vitest) fails CI when a shared entry's spec fields drift from the registry or a shared name is unregistered. The same test compares `applications/docker/environment.yml` pins with the registry and checks installer options/`autoDetectEnvs` for retired tools and the shipped `ide` environment.
- `src/common/toolchain-protocol.ts` owns the generic optional-toolchain descriptor/provider contract; `src/browser/services/toolchain-registry.ts` runs extension contributions with zero providers in a bare build. Toolchain-specific discovery, validation, installs, paths, licenses, and settings stay in the owning extension. See `docs/dev/toolchain-providers.md`.
- `src/browser/tools-sidebar/` owns the **Nuke Tools sidebar**:
  - `nuke-tools-protocol.ts` defines the `NukeToolsContribution` contract and `NukeToolsItem` shape.
  - `nuke-tools-sidebar-widget.tsx` renders Launcher with tiles, pins, and workbench shortcuts, plus Compact list and ranked search.
  - `nuke-tools-sidebar-model.ts` owns category grouping, command ordering, and search ranking.
  - `nuke-tools-sidebar-contribution.ts` registers the left-area view at rank 400 and its native header layout menu.
  - `nuke-core-tools-contribution.ts` registers Nuke Core's own Environment and Health & Diagnostics commands.
  - CSS is copied to `lib/` by the `copy-css` build step.
- Items are grouped by their `category` path. The first element becomes a top-level section. Top-level browsing uses the fixed
  workflow order NukeAI, Notebook, Python, CAD, Visualizer, OpenMC Studio, FESTIM Studio, OpenFOAM Studio, Environment, then
  Health & Diagnostics. Unknown sections follow by `sectionOrder` then label; `categoryOrder` handles nested categories. See
  `docs/dev/tools-sidebar.md` for the canonical order.
- Items may declare `enabled`, `disabledReason`, and `onDidChangeEnabled` for context-sensitive rows. The sidebar also uses
  command-registry enablement. Contributions provide workbench shortcuts through `getWorkbenchContext`. See `docs/dev/tools-sidebar.md`.
- Items may declare `visible` to omit rows whose owning extension is not installed; hidden rows are excluded from search too. Use `enabled` when the row should stay discoverable but dimmed.
- Items may set `iconClass` to a full theme-aware icon class list; it takes precedence over the codicon `icon` name.
- Nuke Tools uses 16 px section icons, including the flat NukeAI Torus and Notebook/Python codicons, and dims the official
  OpenMC, FESTIM, and OpenFOAM marks. See `docs/dev/tools-sidebar.md`.
- Commands must already exist in the Theia `CommandRegistry`; the sidebar only invokes them.
- `src/common/notebook-scene-protocol.ts` and `src/browser/services/notebook-scene-registry.ts` own the optional inline notebook 3D
  scene provider contract. `NukeNotebookSceneRegistry` collects `NukeNotebookSceneContribution` registrations (zero providers in a
  bare build), validates provider id/version/mount, and enforces active-scene budgets (2 per editor, 4 application-wide) via slots;
  providers receive validated mesh/scalar data only and own Three.js scene disposal. No Notebook contract grants file/session access.
- `src/browser/capabilities/` owns the cross-extension capability contract. Capabilities carry an optional positive
  `version` (default `1`); the registry rejects invalid versions and logs the first duplicate id collision once.
  `NukeCapabilityContext` carries legacy active paths plus bounded UI fields (`activeExtension`, `activeDocument`,
  `activeTab`, `activePath`, `selection`, `runState`, `validationSummary`). The context service allowlists declared fields,
  bounds selection (20) and metadata, merges last-wins per key, keeps workspace roots authoritative/frozen, and enforces an
  8 KiB snapshot budget with a fixed drop order. See `docs/dev/capability-registry.md`.
- `src/common/nuke-prompt-action-protocol.ts` + `src/browser/capabilities/nuke-prompt-action-registry.ts` own declarative AI
  prompt actions: `nuke.<domain>.<action>` ids, bounded prompts/display text, context/capability preconditions, first-id-wins
  order, `ready`/`onDidChange`. The registry carries no execution; an optional AI bridge resolves the prompt and runs the
  generic command. See `docs/dev/prompt-actions.md`.
- `src/common/nuke-ai-command-protocol.ts` owns the neutral domain → NukeAI prompt commands: generic
  `nuke.ai.askWithPrompt` with `{ prompt, displayText, agentId?, precondition? }`, plus the deprecated
  `nuke.ai.askFestimWithPrompt` alias that forces the FESTIM preflight for one release. Domains check
  `CommandRegistry.getCommand` so nuke-ai stays optional; capability preconditions must be `read` and not
  `requiresConfirmation`.
- `src/browser/context-actions/` owns the neutral context-action registry (scopes, dedup, stable order, synchronous `when`, `onDidChange`);
  domain menus render command-backed rows without importing the contributor, and toolbar/header surfaces may map the same
  descriptors through nuke-essentials `NukeActionMenu`. See `docs/dev/context-actions.md`.
- `src/common/nuke-mesh-handoff-protocol.ts` is the neutral CAD → FESTIM mesh handoff: payload type, manifest suffix
  (`.festim-mesh.json`), type guard, quality thresholds, and the `nuke.festim.importCadMesh` / `nuke.cad.meshForFestim` command ids.
  Keep tag ids positive/unique/1-based and paths absolute; maps sorted by name; `exterior` is only a surface-less fallback;
  optional `warnings`, advisory `quality`/`qualityReportPath`, and `regionMaterials`/`surfaceRoles` (emitted tag name → CAD
  annotation). nuke-cad writes it, FESTIM receives it; neither imports the other.
- `src/common/python-target-protocol.ts` + `src/node/services/python-target-resolver.ts`/`python-target-service.ts` own opaque Python target ids/revisions, backend-only launch descriptors with filtered environments, readiness probes and targeted install planning. Frontend RPC methods are `listPythonTargets`, `resolvePythonTarget`, `probeNotebookReadiness`, `prepareTargetedInstall`; never accept an arbitrary executable path from the frontend or reuse fallback detection for user code.
- Explicit package installs bind Conda/Mamba to the target prefix, uv to the selected Python path and pip to that
  interpreter. Preserve paths with spaces and distinct venv symlinks. See `docs/dev/service-api.md`.
- `src/browser/services/environment-picker-model.ts` + `notebook-readiness-picker.ts` own Core's grouped environment pickers and advisory notebook-readiness rows: bounded picker waits, coalesced/cached exact-revision probes, no kernel launches, and no blocking of environment switching. See `docs/dev/service-api.md` and `docs/user/environment-management.md`.
- `src/browser/services/environment-deletion-registry.ts` owns `NukeEnvironmentDeletionRegistry` and `NukeEnvironmentDeletionParticipant`. Delete flows ask registered consumers for live-work impacts, show the affected work in a **Delete Anyway/Cancel** warning, treat participant errors as unverified impact, and never kill processes. Notebook registers the active-session participant; new consumers register explicitly and remove themselves with the returned disposable.
- `src/common/nuke-analysis-recipe-protocol.ts` + `src/browser/capabilities/nuke-analysis-recipe-registry.ts` own domain -> notebook analysis recipe contributions. Recipes return reviewed Markdown/code cells and preview metadata only, with optional `resolveArtifact(selection)` mapping one explicitly chosen local file to a validated bounded descriptor (`validateAnalysisArtifactDescriptor`); notebook owns preview/review/insertion and domains own input selection/exports.
- Run environment discovery and package checks asynchronously. Share only pending package probes and bound concurrent imports.
  See `docs/dev/service-api.md`.
- `EnvironmentService` caches a resolved Python command only for the configuration generation that started detection;
  `setConfig`/`clearCache` invalidate in-flight results so background requirement scans never replace the configured
  interpreter. See `docs/dev/service-api.md`.
- Write capabilities preview edits as a `changeSet` and return an `undoToken` after apply; register the reverse handler with the
  singleton `NukeUndoService`. Undo is in-memory and session-scoped; nuke-ai's edit journal is an audit trail, not an undo
  source. See `docs/dev/capability-registry.md`.
- `src/browser/capabilities/nuke-plan-service.ts` owns neutral multi-step plans: read-only previews, confirmed sequential applies,
  best-effort reverse rollback, one plan-level undo, 8 steps, a 10-minute TTL, 20 stored plans, and a workspace/active-path
  context check. `nuke-change-history.ts` keeps the bounded (20) applied-change list without redeeming tokens.
  See `docs/dev/capability-registry.md`.

## Work Guidance

- New global commands that should be discoverable in the sidebar belong in `nuke-core-tools-contribution.ts` or in the relevant feature extension's `*ToolsContribution`.
- Keep the sidebar model pure (`nuke-tools-sidebar-model.ts`) so sorting/grouping logic is unit-testable without a DOM.
- Do not add execution logic to the sidebar widget; it only calls `CommandService.executeCommand`.

## Verification

```bash
npx lerna run build --scope nuke-core
yarn test:ts                              # includes nuke-core TS unit tests
yarn lint
```

## Child NAD Index

- None
