# AI Capabilities

Contracts for the FESTIM capability surface registered through `nuke-core` (`NukeCapabilityContribution`) in `src/browser/capabilities/festim-capabilities.ts`. The catalog in `extensions/nuke-ai/src/common/nuke-capability-catalog.ts` is the single source of truth for prompt lines, tool names, diagnostics, and MCP; add a capability there, never in a private list.

## Reads

| Capability                  | Risk   | Inputs                                                               | Returns                                                                                                                                                                          |
| --------------------------- | ------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nuke.festim.summarizeCase` | `read` | Optional absolute `casePath` (defaults to the loaded case)           | Active path, counts (mesh/materials/species/reactions/sources/ICs/BCs/exports/enclosures/interfaces/manifolds), mesh class, BC inventory, stepsize, material/species inventories |
| `nuke.festim.validateCase`  | `read` | Optional `casePath`, `level` (`basic`/`standard`/`strict`)           | `validateFestimState` findings with severity codes and fixes (ok:false when invalid)                                                                                             |
| `nuke.festim.getRunStatus`  | `read` | Optional absolute `workingDirectory`, `logLines` (1–200, default 40) | Run state, bounded log tail (4 KiB), artifact names; never starts/cancels                                                                                                        |
| `nuke.festim.diagnoseRun`   | `read` | Optional absolute `workingDirectory`, `logLines` (1–200, default 80) | SNES/zero-solution/environment triage findings with evidence (dt/mesh, `1e10`/`1e-10` atol, env)                                                                                 |

Handlers read the loaded state via the optional `FestimStateManager` (plus an optional `FileService` for log tails). Without the state manager or without a loaded case they resolve `ok: false` (`No FESTIM case loaded`). Every capability gates on `when: (context) => context.workspaceRoots.length > 0`; absolute paths are validated against the workspace roots (`isWithinWorkspace`).

## Authoring (preview then apply)

The model never authors raw `model.py`, shell commands, or solver files. Authoring edits the `.nuke-festim` schema only and confirms through `NukeNextActionService`.

| Capability                           | Risk    | Inputs                                                  | Returns                                                                                                  |
| ------------------------------------ | ------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `nuke.festim.previewFestimChange`    | `read`  | `scope` plus `actions` (1–20) or `changes` (1–20)       | `proposalId`, `summary`, `changes`, and a `changeSet { id, title, summary, changes[], applyCapability }` |
| `nuke.festim.applyFestimChange`      | `write` | `proposalId`, optional `casePath`                       | Applied diff, `undoToken`, validate follow-up; `requiresConfirmation`, `undoable`                        |
| `nuke.festim.previewMaterialChange`  | `read`  | `actions`: update/add/remove (1–20), optional `summary` | Material `changeSet` against `applyMaterialChange`                                                       |
| `nuke.festim.applyMaterialChange`    | `write` | `proposalId`                                            | Applied materials diff, `undoToken`; `requiresConfirmation`, `undoable`                                  |
| `nuke.festim.previewSpeciesChange`   | `read`  | `actions`: update/add/remove (1–20)                     | Species `changeSet` against `applySpeciesChange`                                                         |
| `nuke.festim.applySpeciesChange`     | `write` | `proposalId`                                            | Applied species diff, `undoToken`                                                                        |
| `nuke.festim.previewBcChange`        | `read`  | `actions`: update/add/remove (1–20)                     | Boundary-condition `changeSet` against `applyBcChange`                                                   |
| `nuke.festim.applyBcChange`          | `write` | `proposalId`                                            | Applied boundary-condition diff, `undoToken`                                                             |
| `nuke.festim.previewSettingsChange`  | `read`  | `changes`: `{ path, value }` (1–20)                     | Settings `changeSet` against `applySettingsChange`                                                       |
| `nuke.festim.applySettingsChange`    | `write` | `proposalId`                                            | Applied settings diff, `undoToken`                                                                       |
| `nuke.festim.previewMeshChange`      | `read`  | `actions`: update/add/remove (1–20)                     | Mesh `changeSet` against `applyMeshChange`                                                               |
| `nuke.festim.applyMeshChange`        | `write` | `proposalId`                                            | Applied mesh diff, `undoToken`                                                                           |
| `nuke.festim.previewEnclosureChange` | `read`  | `actions`: update/add/remove (1–20)                     | Enclosure `changeSet` against `applyEnclosureChange`                                                     |
| `nuke.festim.applyEnclosureChange`   | `write` | `proposalId`                                            | Applied enclosure diff, `undoToken`                                                                      |

- **Scopes.** `FestimChangeProposalService` stores scoped proposals (`materials`, `species`, `boundaryConditions`, `settings`, `mesh`, `enclosures`): `id`, `scope`, `summary`, `changes: NukeChange[]`, deep-cloned `before`/`after`, `createdAt`. Max 20 proposals, 10-minute TTL, deep-cloned snapshots, and a `scopeError` helper for cross-domain rejection. Generic previews accept the same six scopes.
- **Editable fields.** Materials: `name`, `d0`, `eD`, `kS0`, `eKS`, `solubilityLaw`, `thermalConductivity`, `density`, `heatCapacity`. Species: `name`, `mobile`. Boundary conditions: `name`, `subdomainId`, `speciesId`, `value`, `enforceWeakly`, `penalty`, `pressure`, `h0`, `eH`, `s0`, `eS`, `gasPressure`, `kR0`, `eKr`, `kD0`, `eKd` (kind is immutable in updates). Settings: `atol`, `rtol`, `maxIterations`, `transient`, `finalTime`, `elementDegree`, `elementImmobile`, `convergenceCriterion`, `stepsize.initialValue`, `stepsize.growthFactor`, `stepsize.cutbackFactor`, `showProgressBar`, `logLevel` (`petscOptions` stays in the dashboard Settings tab). Mesh: `kind`, `name`, `coordinateSystem`, `meshDimension`, `gradedRefinement`, `vertices`, `blocks`, `volumeFile`, `facetFile`, `meshName`, `volumeMeshtagsName`, `surfaceMeshtagsName`, `dolfinxMesh`. Enclosures: `name`, `volume`, `temperature`, `gasConstant`, `species`, `surfaces`, `surfaceIds`, `surfaceAreas`, `openings`, `volumeId`, `speciesIds`.
- **Validation.** Each preview builds the `after` slice on a clone, runs `validateFestimState` over the full candidate state, and returns the first error with its fix when invalid. No-op edits are rejected. Raw `modelPy`/`script`/`shell`/`command` inputs are rejected.
- **Stale snapshots.** Apply compares the current scoped slice to `proposal.before` with `festimValuesEqual`; any mismatch (or a missing/expired proposal) fails. Scoped applies also check `scopeError` so a materials proposal cannot be applied through the settings tool.
- **Undo.** Apply writes only the scoped slice through `setState()` (unrelated state is preserved) and registers a reverse handler with `NukeUndoService.register(entry { title, undo() })`, returning the `undoToken`. Undo re-checks equality against `proposal.after` and restores `proposal.before` for that slice alone.
- **Payload bounds.** `data` stays small: `proposalId`, `summary`, and the diff only (each string ≤ 8 KiB, each JSON payload ≤ 32 KiB are enforced by the bridge). Full-state snapshots live only in the in-memory proposal.

## Diagnostics and MCP

Only the four reads are `diagnostics: true` (the Nuke Diagnostics agent may call them) and only those four are on the MCP read-only allowlist (`mcpReadOnly: true` + `mcpOrder` 17–20). Previews and applies are chat-only and never MCP-allowlisted; the drift test (`nuke-capability-catalog.test.ts`) enforces the 240-line prompt budget, unique ids, sanitized tool names (`nuke_festim_*`), and the read-only guards.

## Skill and cards

`extensions/nuke-ai/skills/festim/SKILL.md` (frontmatter `name: festim`) carries the world model (state shape, id rules, expression vocabulary, weak-coupling gate, manifold placement, parallel limits) and the preview → diff → confirm → undo flow. Card labels for every tool live in `nuke-tool-call-summary.ts` (`TOOL_LABELS`); the generic `changeSet` diff and `undoToken` render through the same card.
