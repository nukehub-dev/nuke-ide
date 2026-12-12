---
name: openmc-studio
description: Summarize, validate, create, explain and fix findings, plan a grouped setup, edit settings/materials/tallies/CSG/DAGMC, export Python, import CAD, run, and poll an OpenMC Studio project. Use when a user asks about the active model, wants to change the model safely, import a DAGMC model, or needs a simulation run, its status, or a diagnosis.
---

# OpenMC Studio

Use this skill for the active OpenMC project. The normal sequence is summarize, validate, import CAD when needed,
run, then poll status. Do not skip validation before a run.

## Tool names

Capability ids are stable registry identifiers. Chat calls use sanitized tool names: `nuke.openmc.validateProject` is
exposed as `nuke_openmc_validateProject`, and the other ids in this skill follow the same dots-to-underscores mapping.

## Prerequisites

Before starting a run, confirm that:

- the active project is saved, or the user supplies an absolute `workingDirectory` inside the workspace;
- the selected Python environment contains OpenMC, and the project has a cross-sections configuration;
- the model is valid at the standard level;
- any DAGMC geometry has already been imported with its region manifest.

If the environment or cross-section setup is missing, report the specific message from the capability. Do not
attempt to install packages or download nuclear data through chat.

## Summarize the project

Call `nuke_openmc_summarizeProject` with `{}`. It returns the project path, name, description, author, dirty flag,
entity counts (surfaces, cells, universes, lattices, materials, tallies, meshes), and run settings (mode, particles,
inactive batches, batches, and the DAGMC file when set).

Use the summary to answer questions about project contents and run settings without touching the backend.

## Preview, apply, and undo project metadata

The project name, description, and author are editable through the same preview/apply/undo flow. Version, creation
and modification timestamps, and the multi-group backup are never editable.

1. **Preview** with `nuke_openmc_previewProjectMetadata` and `{ "updates": { ... } }`. At least one of `name`,
   `description`, or `author` must change. The name must be non-empty after trimming and at most 120 characters,
   the description at most 500, and the author at most 120. An empty description or author clears the field. The
   preview rejects unknown fields, non-string values, a field already at the requested value, and a request that
   changes nothing.
2. **Apply** with `nuke_openmc_applyProjectMetadata` and only the preview proposal id after explicit confirmation.
   A stale preview is rejected when the project metadata changed since the preview; preview again instead of
   guessing.
3. **Undo** restores only the changed metadata fields and fails if any of them changed again after apply.

## Read inventories before an edit

The edit flows take numeric ids. Resolve them with the read-only inventories first; never invent an id.

- `nuke_openmc_summarizeMaterials` - up to 200 materials with id, name, density/unit, nuclide count (not the list),
  depletion, volume, temperature, and CAD provenance.
- `nuke_openmc_summarizeTallies` - up to 200 tallies with id, name, scores, estimator, filter types with the first 20
  bins and the full count, nuclides, and moment flags.
- `nuke_openmc_summarizeGeometry` - counts plus up to 100 surfaces, 100 cells, 100 universes, 50 lattices, and 100 DAGMC
  volumes with material assignments; `issues` carries the first 20 CSG validation findings. Pass
  `{ "includeDagmc": false }` to omit the DAGMC list.

## Context and prompt actions

`#nukeContext` carries the active OpenMC project, tab and path, bounded selection, run state, validation counts, and saved-document state. Read it before asking for a path. OpenMC surfaces also expose declarative prompt actions such as **Fix a finding with AI**, **Explain a finding**, **Preview a setup plan**, and **Add a tally**; use one only when it is registered, and keep the capability preconditions read-only.

## Explain findings and preview fixes

1. **Explain** with `nuke_openmc_explainFinding` and `{ "level": "project" | "run", "finding": { "category", "code"?, "path"?, "message"?, "suggestion"? } }`. It re-reads diagnostics, matches by code, path, then exact message, and returns the cause, scope, affected count, available codes, and validation counts. It never changes state.
2. **Preview** with `nuke_openmc_suggestFindingFix` and the same finding. It accepts deterministic schema edits for the matched category, validates the full candidate, and returns a `changeSet` with validation provenance and a `proposalId`. Run-log, depletion, environment, and `dagmc-missing` findings are refused; explain the manual step instead of widening the scope.
3. **Apply** only the returned `proposalId` with `nuke_openmc_applyFindingFix` after explicit confirmation. It rejects stale and cross-scope proposals and returns an `undoToken`.

## Validate before running

Call `nuke_openmc_validateProject` with:

- `level` - `basic`, `standard` (default), or `strict`.
- optional `checks` - booleans for `geometry`, `materials`, `settings`, `tallies`, and `overlaps`.

A successful validation returns the backend validation result. A failure returns `ok: false` with the validation
issues and an error/warning count. Never call `nuke_openmc_runSimulation` while validation has errors; fix the model
or report the issues to the user first.

## Preview, apply, and undo settings

Change run settings only through the preview, apply, and undo flow. Never describe a setting as changed until an
apply result confirms it. Read `nuke_openmc_summarizeSettings` first to get the run mode and every current value;
unset optional values are `null`.

1. **Preview** with `nuke_openmc_previewSettings`:

   - `changes` - 1 to 20 objects with a supported `path` and its proposed `value`.
   - optional `summary` - a short description shown with the diff.

   The preview is read-only. It validates every path and value, rejects the whole request on any error, rejects a
   request that changes nothing, and returns a `changeSet` diff plus the apply capability. Show every changed path with
   its before and after value.

2. **Apply** with `nuke_openmc_applySettings` and `{ "proposalId": "<id from the preview>" }`. Apply only after the
   user explicitly confirms the shown diff. The capability requires confirmation and rejects a stale proposal when the
   settings changed since the preview; preview again instead of guessing values. The apply result returns the same
   change set plus an `undoToken`.

3. **Undo** reports whether the change can be undone in this session. The user confirms **Undo** in the card or chat
   before the reverse handler runs. An undo token is one-shot: a redeemed, expired, or unknown token returns
   `This change can no longer be undone.` Undo state is in memory only and does not survive an IDE restart or reload.

Supported paths:

| Path                          | Rule                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `run.particles`               | integer >= 1                                                                         |
| `run.inactive`                | integer >= 0; only when the current run mode has inactive                            |
| `run.batches`                 | integer >= 1                                                                         |
| `seed`                        | integer >= 0                                                                         |
| `threads`                     | integer >= 1                                                                         |
| `verbosity`                   | integer 1 to 10                                                                      |
| `energyMode`                  | `continuous-energy` or `multigroup`                                                  |
| `photonTransport`             | boolean                                                                              |
| `electronTreatment`           | `led` or `ttb`                                                                       |
| `atomicRelaxation`            | boolean                                                                              |
| `sourceRejectionFraction`     | number from 0 to 1                                                                   |
| `output.summary`              | boolean                                                                              |
| `output.tallies`              | boolean                                                                              |
| `output.path`                 | non-empty string, no control characters, at most 255; relative or workspace-absolute |
| `cutoff.energyNeutron`        | finite number greater than 0                                                         |
| `cutoff.energyPhoton`         | finite number greater than 0                                                         |
| `cutoff.time`                 | finite number greater than 0                                                         |
| `cutoff.timePhoton`           | finite number greater than 0                                                         |
| `cutoff.weight`               | finite number greater than 0                                                         |
| `cutoff.weightAvg`            | finite number greater than 0                                                         |
| `kinetics.enabled`            | boolean; the dashboard-generated IFP tallies must already exist                      |
| `kinetics.ifpNGenerations`    | integer greater than 0 and at most the inactive batches                              |
| `kinetics.numPrecursorGroups` | integer 1 to 8 (1 means total only)                                                  |
| `kinetics.computeBetaEff`     | boolean                                                                              |

Nested writes preserve unrelated keys in `output`, `cutoff`, and `kinetics`. Enabling kinetics does not add the IFP
tallies; they must already exist. `kinetics.ifpNGenerations` cannot exceed `run.inactive`, including when a later
change lowers the inactive count. `output.path` is not created or deleted. Sources use their own flow below, and
random ray, CMFD, and geometry have separate controls. Report the rejection message instead of trying another path.

## Preview, apply, and undo source edits

Source edits only apply to fixed-source runs. Read `nuke_openmc_summarizeSources` first for the run mode, the
`fixedSource` flag, and every source index; file, compiled, mesh, and tokamak rows are read-only.

1. **Preview** with `nuke_openmc_previewSourceChange` and 1 to 16 actions:
   - `{ "action": "add", "source": { "spatial": { ... }, "energy": { ... }, "angle": { ... }, "time": { ... }, "particle": "neutron" } }`
   - `{ "action": "update", "index": 0, "source": { ... } }`
   - `{ "action": "remove", "index": 1 }`
     An independent source needs a spatial and energy distribution; angle, time, particle, and strength are optional.
     Spatial types are point, box, sphere, cylinder, cartesian, cylindrical, spherical, and pointcloud; mesh, file,
     compiled, and tokamak sources are rejected. Energy types are discrete, uniform, Maxwell, Watt, normal, power law,
     tabular, mixture, decay spectrum, and Muir; angles are isotropic, monodirectional, and mu-phi; times are delta,
     uniform, discrete, tabular, and mixture. The preview rejects duplicate or out-of-range indexes, non-finite values,
     non-positive sizes and radii, mu outside [-1, 1], phi outside [0, 2π], and any source that cannot serialize.
2. **Apply** with `nuke_openmc_applySourceChange` and only the preview proposal id after explicit confirmation. A
   stale preview is rejected when the source list changed; preview again.
3. **Undo** restores the previous source list only while the applied list is unchanged.

An eigenvalue or other run mode rejects the preview with `Sources only apply to fixed-source runs.` Never switch the
run mode to make a source edit succeed.

## Preview, apply, and undo material edits

Read the active project first and never invent nuclides, densities, volumes, colors, or names. Call
`nuke_openmc_summarizeMaterials` to resolve every `materialId`.

1. **Preview** with `nuke_openmc_previewMaterialChange` and `actions` containing 1 to 20 objects:
   - `{ "action": "update", "materialId": N, "updates": { ... } }`
   - `{ "action": "add", "material": { "name": "...", "density": ..., "densityUnit": "g/cm3", ... } }`
   - `{ "action": "remove", "materialId": N }`

   Updatable fields are `name`, `density`, `densityUnit`, `nuclides`, `thermalScattering`, `color`, `temperature`,
   `volume`, `isDepletable`, `ncrystalCfg`, and `isotropic`. `id`, `macroscopic`, and CAD provenance are read-only.
   Adds receive the next id and require a unique name. Duplicate actions and NCrystal/thermal-scattering conflicts are
   rejected.

2. **Apply** with `nuke_openmc_applyMaterialChange` and the preview id after explicit confirmation. A stale preview is
   rejected; preview again instead of guessing.

3. **Undo** from the apply `undoToken`. Undo restores only the changed materials and fields and fails if they changed
   again after apply.

## Preview, apply, and undo tally edits

Call `nuke_openmc_summarizeTallies` to resolve every `tallyId`.

1. **Preview** with `nuke_openmc_previewTallyChange` and 1 to 20 update/add/remove actions. Updatable fields are
   `name`, `scores`, `nuclides`, `estimator`, `multiplyDensity`, and `higherMoments`; filters, triggers, and derivatives
   are preserved and cannot be edited in this flow.

   Adds accept optional `filters` and default `nuclides` to `["total"]`. Scores must be catalog names or numeric `MT<n>`
   values. New tallies receive the next id, and a provided name must be unique.

2. **Apply** with `nuke_openmc_applyTallyChange` and the preview id after explicit confirmation. A stale preview is
   rejected; preview again.

3. **Undo** from the apply `undoToken`. Undo restores only the changed fields and fails if they changed again.

## Preview, apply, and undo a setup plan

A setup plan groups settings, sources, materials, and tallies into one reviewed unit. Read the relevant inventories and `nuke_openmc_summarizeSettings` first; never invent an id or value.

1. **Preview** with `nuke_openmc_previewSetupPlan` and optional `title`, `summary`, and `settings`, `sources`, `materials`, `tallies` sections. Each section uses the same `changes` or `actions` shape as its scoped preview. The plan validates the full candidate once and returns a `planId`, per-scope steps, and validation counts; it writes nothing.
2. **Review** every step, the merged before/after diff, and the full-candidate validation. Geometry, DAGMC, project metadata, runs, creation, CAD import, and Python export are outside a setup plan and are refused.
3. **Apply** only the `planId` with `nuke_openmc_applySetupPlan` after explicit confirmation. It re-checks drift and validation, delegates each scope to its existing apply capability, and returns one plan-level `undoToken` only on full success. Report partial state and rollback failures honestly; do not claim an atomic result when a step failed.

## Create a project

Call `nuke_openmc_createProject` with `name`, a workspace `path` ending in `.nuke-openmc`, and optionally `templateId`
and `parameters`. The path must not exist; a dirty open project is refused, and a clean one needs `replaceExisting`.
Creation writes a new file and is not undoable, so use it only when the user explicitly asks for a new project.

## Export the Python script

Call `nuke_openmc_exportPython` with an optional workspace `path`, `mode` (`single` or `separate`), and the
`includeComments`/`includeShebang` flags. Single mode defaults to `model.py` beside the saved project; separate mode
writes the split modules into the project directory or the given directory. An existing file needs `overwrite: true`.
Export writes a new file and is not undoable.

## Preview, apply, and undo CSG geometry edits

Read the project summary first, then `nuke_openmc_summarizeGeometry`; never guess surface, cell, universe, or lattice ids.

1. **Preview** with `nuke_openmc_previewGeometryChange` and 1 to 48 actions:
   - `{ "action": "add", "kind": "surface" | "cell" | "universe" | "lattice", "value": { ... } }` - the id is optional
     and receives the next free id; an explicit id must be unused.
   - `{ "action": "update", "kind": ..., "id": N, "updates": { ... } }` - the id cannot change.
   - `{ "action": "remove", "kind": ..., "id": N }`.

   The preview rejects dangling references (a surface a cell region still uses, a cell a universe lists, a universe a
   lattice or fill still uses, a fill pointing at a missing universe or lattice) and runs the same validation as the
   CSG Builder. A project with a DAGMC file set must clear it before CSG authoring.

2. **Apply** with `nuke_openmc_applyGeometryChange` and the preview id after explicit confirmation. A geometry change
   made after the preview rejects the apply; preview again.

3. **Undo** restores the previous geometry only while it still matches the applied result.

## Preview, apply, and undo DAGMC volume assignments

Requires a loaded `.h5m` model (`settings.dagmcFile` and `settings.dagmcInfo`). The material must already exist. Call
`nuke_openmc_summarizeGeometry` to resolve every `volumeId` and its current material.

1. **Preview** with `nuke_openmc_previewDagmcChange` and 1 to 32 actions:
   - `{ "action": "assign", "volumeId": N, "material": "..." }` - an empty name unassigns.
   - `{ "action": "setFlags", "autoGeomIds"?: boolean, "autoMatIds"?: boolean }`.

2. **Apply** with `nuke_openmc_applyDagmcChange` after explicit confirmation. Apply writes the `.h5m` through the
   backend, rolls back earlier writes if a later assignment fails, and only then updates project state.

3. **Undo** restores both the file assignments and the project state; it fails if the values changed after apply.

## Import a NukeCAD DAGMC model

Call `nuke_openmc_importCad` with:

- `h5mPath` - absolute path to the `.h5m` model inside the workspace.
- `manifestPath` - optional absolute path to the sibling `.regions.json` manifest.

The import creates placeholder materials for manifest names that do not exist yet, sets the DAGMC file and info in
settings, and returns the created material names, warnings, and the parsed manifest. It is a write operation and
asks for confirmation. Use the `dagmcPath` and `regionManifestPath` returned by `nuke_cad_exportDagmc`.

After import, run `nuke_openmc_validateProject` before starting a simulation.

## Run and poll

Call `nuke_openmc_runSimulation` with:

- optional `workingDirectory` - absolute run directory. Defaults to the saved project's directory.
- optional `generateXml` - defaults to `true`.
- optional `threads` - positive integer.
- optional `restartFile` - restart file path.
- optional `mpi` - `{ "enabled": true, "processes": N, "hosts": [...] }` when MPI is requested.

The run validates at the standard level and refuses to start when validation fails or OpenMC is unavailable. It is
an execute-risk tool and asks for confirmation. Run it only with explicit user intent.

Poll `nuke_openmc_getRunStatus` with the same `workingDirectory` and optional `logLines` (1-200, default 40). A
result with `running: false` means no matching active run remains. When a run is active, report the process id,
start time, log path, and the returned log tail.

## Run insights

Use `nuke_openmc_diagnoseProject` for read-only validation, environment, cross-section, and DAGMC findings with severity codes; use `nuke_openmc_diagnoseRun` to triage the active run log tail. `nuke_openmc_getRunStatus` reports whether a run is active and returns the log tail. `nuke_openmc_explainRun` explains the latest completed run from its statepoint: k-eff estimate and trend, entropy trend, generations, capped tally results, and drift/uncertainty warnings; it never starts or changes a run. Explain a finding with `nuke_openmc_explainFinding` and suggest a fix with `nuke_openmc_suggestFindingFix`; neither starts, cancels, or restarts a run. Findings are capped and marked when truncated.

## Failure recovery

- **Validation errors** - report the issues, fix the model or import, and validate again. Do not start the run.
- **OpenMC unavailable** - report the environment error and ask the user to fix the selected environment.
- **Run did not start** - report the start error from the response. Do not retry blindly.
- **Run status missing** - check the exact working directory and whether the run already completed. A completed
  run may still have produced a statepoint in the run directory.
- **Missing cross sections** - report the cross-section error; do not guess paths.

Write and execute tools ask for confirmation and must be run with explicit user intent.

## Handoff to the visualizer

After a successful run, use `nuke_viz_summarizeStatepoint` with the absolute statepoint path, or
`nuke_viz_openStatepoint` when the user wants to open it in the viewer. Capture only DAGMC viewports with
`nuke_viz_captureView`.
