# OpenMC Handoff

The **OpenMC handoff** imports OpenMC tally results into the active FESTIM case as uniform-per-volume source descriptors, and can plan a checkpoint temperature for `model.temperature`. It is a one-shot import: the case stores ordinary FESTIM sources and temperature definitions, not a live link to OpenMC.

The import never runs OpenMC or FESTIM. Preview is read-only; apply writes `model.py` and a `<stem>.patched.nuke-festim` copy and adopts the updated case in the dashboard.

---

## Open the dialog

| Entry           | How to reach it                                                                             |
| --------------- | ------------------------------------------------------------------------------------------- |
| FESTIM Sources  | Open **Sources & ICs** and choose **From OpenMC**                                           |
| Command Palette | `Ctrl+Shift+P` → **FESTIM/Sources: Import OpenMC Tallies...** (`nuke.festim.openMcHandoff`) |
| OpenMC Studio   | **Simulation Comparison** → a loaded statepoint card → **Send to FESTIM**                   |
| NukeAI          | **Import OpenMC Tallies** in the NukeAI Nuke Tools section                                  |

The `nuke.festim.openMcHandoff` command accepts optional arguments; OpenMC Studio passes them to preselect the dialog:

```json
{ "statepointPath": "/abs/path/statepoint.100.h5", "tallyId": 4, "score": "flux" }
```

The OpenMC Studio action only appears when FESTIM Studio is installed in the build; a stripped build has no dead row. The NukeAI row is hidden the same way.

> **Save the project first.** The handoff writes `model.py` and the patched copy next to the `.nuke-festim` file. Preview works for an unsaved case, but **Apply to case...** stays disabled until the project has a path.

---

## What you can import

- **A `.nuke-openmc` project** — reads its tally definitions (ids, names, scores) and maps each supported tally.
- **An OpenMC statepoint** (`.h5`) — reads the tally means from the statepoint. This path needs the `openmc` package in the selected Python environment; without it the preview reports a clear error and suggests passing tally data directly.
- **Explicit tally rows** — repeatable rows with tally id, score, value, target volume, target species, and name. A row with only a value maps a **synthetic tally**, so you can preview the flow without a statepoint or OpenMC installed. When a project or statepoint is selected, a row needs a value to add a synthetic source; otherwise the selected source's tallies are mapped, and a preselected tally row is only a hint.
- **The tritium generation preset** — on by default, `1e18 atoms/m^3/s` on the first volume. Scale it to the design breeding rate before running.
- **A checkpoint temperature** — optional, see below.

The score decides the descriptor kind:

| Score                                                                | Descriptor                         |
| -------------------------------------------------------------------- | ---------------------------------- |
| `heating`                                                            | `F.HeatSource` (`W/m^3`)           |
| `flux`, `absorption`, `fission`, `total-fission`, `(n,...)`, `mt...` | `F.ParticleSource` (`atoms/m^3/s`) |
| Anything else                                                        | Reported as a warning and skipped  |

---

## Preview, confirm, apply

1. Choose the project or statepoint, or add tally rows.
2. Choose **Preview**. The dialog shows:
   - findings grouped by **error**, **warning**, and **info**, each with its fix;
   - the mapped **source descriptor table** (kind, name, volume, species, value, unit, provenance);
   - the planned **checkpoint temperature** summary when requested;
   - the exact **`model.py` patch** text.
3. Review the table and patch. **Apply to case...** stays disabled while the preview reports an error.
4. Choose **Apply to case...**, read the confirmation, and choose **Confirm apply**. This writes `model.py` and `<stem>.patched.nuke-festim`, then adopts the returned case state in the dashboard and marks it dirty.

The success panel lists every written path. The patched copy holds the same state as the dashboard and records what the apply wrote; it does not restore the pre-apply case. There is no automatic dashboard undo for this import — review the Sources & ICs and Temperature & Heat tabs, then validate and save. In NukeAI chat, the apply tool does return an in-session `undoToken` that restores the pre-apply case.

Applying again replaces the previous `# --- OpenMC handoff patch (festim-studio) ---` section in `model.py` instead of appending a second copy.

---

## Checkpoint temperature (same-mesh rule)

A checkpoint temperature plans:

```python
model.temperature = F.read_function_from_file(filename=..., name="f", timestamp=..., backend=...)
```

The checkpoint **reuses the case mesh**. The dialog prefills the mesh id from the case; when the checkpoint mesh id differs, the preview reports an error and apply stays disabled.

A different mesh needs an explicit `mesh=` interpolation path in the generated script. That is a deliberate solver change, not a handoff: do not bypass the error by clearing the mesh id unless you intend to review and edit the generated code.

Visualisation outputs (`.xdmf`, `.vtkhdf`, `.vtx`) cannot be read back as checkpoints; write the checkpoint export (`.bp` or `.h5`) instead.

---

## Limitations

- **Uniform per volume.** Each tally maps its per-volume mean, not a spatially resolved field. A mesh-filtered tally shows an info finding and keeps the uniform mean; importing a mesh-field `.h5` is not part of this flow.
- **No live link.** Editing the OpenMC project or statepoint later does not update the FESTIM case. Import again to add a new set of sources.
- **Statepoint reading needs `openmc`.** Synthetic rows and `.nuke-openmc` tally definitions do not.
- **The apply writes files.** The generated `model.py` patch is declarative source text; the import never executes the solver.
- **No raw script authoring.** The dialog and NukeAI accept tally selectors, paths, and checkpoint fields, never a raw `model.py`, shell command, or full case state.
- **NukeAI parity.** The preview capability is read-only and available to external MCP; the apply capability is a confirmed write and is never exposed through MCP.

---

## NukeAI tools

| Capability id                      | Tool name                          | Risk             |
| ---------------------------------- | ---------------------------------- | ---------------- |
| `nuke.festim.previewOpenMcHandoff` | `nuke_festim_previewOpenMcHandoff` | read             |
| `nuke.festim.applyOpenMcHandoff`   | `nuke_festim_applyOpenMcHandoff`   | write, confirmed |

The preview accepts `openmcProjectPath`, `openmcStatepointPath`, `tallyFilter`, `checkpoint`, `includeTritiumPreset`, and an optional `workingDirectory` — all paths must be absolute and inside the workspace. The apply takes the preview `proposalId` (and optionally a `workingDirectory`). A stale case or an expired preview is rejected; preview again.

---

## Troubleshooting

| Symptom                                                    | Fix                                                                                                              |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `OpenMC is not installed in the active Python environment` | Use synthetic tally rows or a `.nuke-openmc` project, or select an environment with `openmc`.                    |
| `Checkpoint temperature import mesh mismatch`              | Set the checkpoint mesh id to the case mesh id, or plan the interpolation in the generated script deliberately.  |
| `No volume subdomains in the case state`                   | Add the volume subdomain the source should fill before previewing.                                               |
| `Apply to case...` is disabled                             | Fix every error finding, or save the project so the dialog has a working directory.                              |
| No tally appears in the descriptor table                   | Check the score; only heating and particle-rate scores map. Mesh-filtered tallies still use the per-volume mean. |

---

## Related

- [Simulation Dashboard](simulation-dashboard.md) — Sources & ICs and Temperature & Heat authoring.
- [Coverage and Limitations](coverage.md) — the FESTIM support boundary.
- [OpenMC Simulation Comparison](../../../openmc-studio/docs/user/simulation-comparison.md) — the statepoint surface with **Send to FESTIM**.
- [NukeAI Actions](../../../nuke-ai/docs/user/actions.md) — the sidebar action and tool names.
