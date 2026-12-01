# OpenMC Handoff

The **OpenMC handoff** imports OpenMC tally results into the active FESTIM case. The default **Uniform per volume** mode maps tally means onto ordinary source descriptors; **Spatial (same mesh)** maps one unstructured mesh-filter tally onto a per-cell DG0 source field when the tally mesh and the case mesh are proven identical. Both modes can plan a checkpoint temperature for `model.temperature`. It is a one-shot import: the case stores ordinary FESTIM sources and temperature definitions, not a live link to OpenMC.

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
- **Explicit tally rows** — repeatable rows with tally id, score, value, target volume, target species, and name. A row with only a value maps a **synthetic tally**, so you can preview the flow without a statepoint or OpenMC installed. When a project or statepoint is selected, a row needs a value to add a synthetic source; otherwise the selected source's tallies are mapped, and a preselected tally row is only a hint. Tally rows are a uniform-mode input; spatial mode selects one detected mesh-filter tally instead.
- **A spatially resolved field** — **Spatial (same mesh)** imports one unstructured mesh-filter tally as a DG0 checkpoint source field, with an explicit source rate, scale, and resulting unit. See [Spatial mode](#spatial-mode-same-mesh).
- **The tritium generation preset** — on by default in uniform mode, `1e18 atoms/m^3/s` on the first volume. Scale it to the design breeding rate before running. Spatial mode does not add the preset, because the spatial field is the source for that handoff.
- **A checkpoint temperature** — optional, see below.

The score decides the descriptor kind:

| Score                                                                | Descriptor                         |
| -------------------------------------------------------------------- | ---------------------------------- |
| `heating`                                                            | `F.HeatSource` (`W/m^3`)           |
| `flux`, `absorption`, `fission`, `total-fission`, `(n,...)`, `mt...` | `F.ParticleSource` (`atoms/m^3/s`) |
| Anything else                                                        | Reported as a warning and skipped  |

---

## Spatial mode (same mesh)

Spatial mode turns one unstructured mesh-filter tally into a per-cell source field. It is a strict same-mesh import, not an interpolation:

- The case must use **MeshFromXDMF** with **Cartesian** coordinates (a materialized XDMF volume mesh). Mesh1D, cylindrical/spherical coordinate systems, and external DOLFINx mesh variables stay uniform.
- The selected tally must have a single **unstructured** mesh filter and no other bin filters; every mesh element must carry one value for the chosen score.
- The preview reads the case XDMF mesh with dolfinx and locates every tally cell centroid in it. The element counts must match, the mapping must be one-to-one, and the largest centroid offset must stay within the relative **Mesh tolerance** (default `1e-6`). OpenMC mesh coordinates are centimetres, so they are converted to metres before the check.
- A regular/rectilinear/cylindrical/spherical tally mesh, a different cell layout, or a missing dolfinx environment reports a precise finding and **falls back to Uniform per volume**. Nothing is interpolated or silently remapped.

The normalization is explicit and is never inferred:

```text
value[unit] = tally_mean[per source particle] × sourceRate[1/s] × scale
             ÷ element volume [m^3]      (only when Divide by element volume is on)
```

| Control                      | Meaning                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| **Source rate**              | OpenMC source particles per second.                                                         |
| **Scale**                    | Your multiplier from the tally-score unit to the target field unit (for example eV → J).    |
| **Divide by element volume** | Divide each tally value by its unstructured-mesh element volume (OpenMC cm³ → m³).          |
| **Result unit**              | Required text shown in the preview and stored on the descriptor, for example `atoms/m^3/s`. |
| **Mesh tolerance**           | Relative centroid tolerance for the same-mesh proof.                                        |

The field is written as a DG0 function checkpoint with a deterministic name such as `openmc_source_7_flux.h5` (family `DG`, order `0`, timestamp `0`) next to the project file. The added source uses the existing `checkpoint` source field, so the generated script reads it with `F.read_function_from_file(..., family='DG', order=0, mesh=mesh_<id>.mesh, backend=...)`; there is no new project-schema field. The tritium preset is not added in spatial mode.

Spatial mode needs an OpenMC **statepoint** (the tally means and mesh cell coordinates come from the results), so it requires `openmc`; dolfinx/io4dolfinx read the XDMF mesh and write the checkpoint. A `.nuke-openmc` project alone carries only tally definitions, so spatial mode detects the mesh filter but falls back to uniform. A preview without the required dependencies reports why it fell back; the uniform flow still works.

---

## Preview, confirm, apply

1. Choose the import mode (uniform or spatial), then choose the project or statepoint; in uniform mode you can also add tally rows.
2. Choose **Preview**. The dialog shows:
   - findings grouped by **error**, **warning**, and **info**, each with its fix;
   - for spatial mode, the **same-mesh status**, normalization formula, field statistics, preview rows, and source checkpoint;
   - the mapped **source descriptor table** (kind, name, volume, species, value, unit, checkpoint, provenance);
   - the planned **checkpoint temperature** summary when requested;
   - the exact **`model.py` patch** text.
3. Review the table and patch. **Apply to case...** stays disabled while the preview reports an error.
4. Choose **Apply to case...**, read the confirmation, and choose **Confirm apply**. This writes `model.py`, the spatial checkpoint when present, and `<stem>.patched.nuke-festim`, then adopts the returned case state in the dashboard and marks it dirty.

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

- **Uniform by default.** Uniform mode maps each tally's mean, not a spatially resolved field. Use Spatial (same mesh) for one unstructured mesh-filter tally; structured tally meshes are uniform-only because a same-mesh import cannot be proven for them.
- **Spatial is same-mesh only.** A tally on a different cell layout falls back to uniform with a finding; there is no interpolation, sampling, or regular-mesh point location.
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

The preview accepts `mode` (`uniform` or `spatial`), `spatial` (`tallyId`, `score`, `sourceRate`, `scale`, `perVolume`, `unit`, `meshTolerance`, and optional checkpoint overrides; `unit` is required), `openmcProjectPath`, `openmcStatepointPath`, `tallyFilter`, `checkpoint`, `includeTritiumPreset`, and an optional `workingDirectory` — all paths must be absolute and inside the workspace. The apply takes the preview `proposalId` (and optionally a `workingDirectory`). A stale case or an expired preview is rejected; preview again.

---

## Troubleshooting

| Symptom                                                    | Fix                                                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OpenMC is not installed in the active Python environment` | Use synthetic tally rows or a `.nuke-openmc` project, or select an environment with `openmc`.                                                           |
| `Checkpoint temperature import mesh mismatch`              | Set the checkpoint mesh id to the case mesh id, or plan the interpolation in the generated script deliberately.                                         |
| `No volume subdomains in the case state`                   | Add the volume subdomain the source should fill before previewing.                                                                                      |
| `Apply to case...` is disabled                             | Fix every error finding, or save the project so the dialog has a working directory.                                                                     |
| No tally appears in the descriptor table                   | Check the score; only heating and particle-rate scores map. A mesh-filtered tally stays at its per-volume mean unless Spatial (same mesh) is available. |
| Spatial stays disabled                                     | Use a MeshFromXDMF case, save the project, and preview once so the dialog can detect an unstructured mesh tally.                                        |
| Spatial preview falls back to uniform                      | The tally mesh is structured, has extra filters, differs from the case cells beyond the tolerance, or dolfinx is unavailable; read the finding.         |
| `DG0 checkpoint has N dofs for M mesh values`              | The case mesh changed after preview; preview the handoff again before applying.                                                                         |

---

## Related

- [Simulation Dashboard](simulation-dashboard.md) — Sources & ICs and Temperature & Heat authoring.
- [Coverage and Limitations](coverage.md) — the FESTIM support boundary.
- [OpenMC Simulation Comparison](../../../openmc-studio/docs/user/simulation-comparison.md) — the statepoint surface with **Send to FESTIM**.
- [NukeAI Actions](../../../nuke-ai/docs/user/actions.md) — the sidebar action and tool names.
