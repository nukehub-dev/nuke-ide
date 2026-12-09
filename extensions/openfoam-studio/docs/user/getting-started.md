# Getting Started

OpenFOAM Studio targets the foamForNuclear `v2512` Python API on **ESI OpenFOAM `v2606`**. The toolchain is a source install, not a pip-only dependency.

## Prerequisites

- Python 3.10 or newer for the selected NukeIDE environment.
- ESI/OpenCFD OpenFOAM `v2606`, sourced so `WM_PROJECT_VERSION=v2606` and `WM_PROJECT_DIR` are set.
- foamForNuclear `v2512`, installed from source.
- GeN-Foam built and available as `GeN-Foam` on `PATH`.
- `foamlib` (installed with the foamForNuclear Python package).
- `mpirun` for parallel cases; serial runs work without MPI.

foamForNuclear, GeN-Foam, OFFBEAT, and OpenFOAM are GPL-3.0. Review the upstream license before redistributing a bundled runtime.

## Install foamForNuclear

Clone the pinned foamForNuclear source and install its Python API into the NukeIDE environment:

```bash
git clone https://gitlab.com/foamForNuclear/foamForNuclear.git
cd foamForNuclear
pip install ./pythonapi
```

Build GeN-Foam following the foamForNuclear build instructions for ESI OpenFOAM `v2606`. The environment probe expects the resulting `GeN-Foam` executable on `PATH`; it does not discover a build tree by itself.

## Check the environment

1. Select the Python environment in **Settings → Nuke Utils**.
2. Open the **OpenFOAM Studio** dashboard and its **Environment** card.
3. Select **Check environment**.

The probe reports the selected interpreter, the foamForNuclear version, `WM_PROJECT_VERSION`, the detected OpenFOAM flavour, the `GeN-Foam` executable, `foamlib`, and `mpirun`. The toolchain is **ready** only when foamForNuclear and foamlib import, OpenFOAM is the supported `v2606` line, and `GeN-Foam` is on `PATH`.

Missing or mismatched items appear as findings with a suggested fix. A wrong OpenFOAM version blocks the run path; a missing MPI runtime only removes parallel execution.

![OpenFOAM Studio dashboard with the environment findings](images/openfoam-dashboard.png)

The dashboard groups the workbench into six sections: **Environment**, **Guided case**, **Materials & nuclear data**, **Run**, **Results**, and **Sweeps & comparison**. A compact **Run readiness** strip sits directly above the Run section.

## Build the guided case

The guided `slab-1d-1g` template is a one-group neutron-diffusion slab:

| Setting          | Default                                     |
| ---------------- | ------------------------------------------- |
| Slab height      | 1.5 m                                       |
| Cross-section    | 0.1 m × 0.1 m                               |
| Axial cells      | 150                                         |
| Solver           | GeN-Foam, `diffusionNeutronics`             |
| Boundary patches | `walls` zero-gradient, `top`/`bottom` fixed |
| End time         | 1 s                                         |
| Time step        | 1e-9 s                                      |
| Write control    | `adjustableRunTime`, interval 1             |
| MPI processes    | 1                                           |

The builder accepts height, cross-section, cell-count, end-time, time-step, write-interval, fuel-fraction, and process overrides, and keeps the same one-group physics.

1. In the **Guided case** section, choose an output directory inside the workspace.
2. Enter a project name and confirm the guided parameters.
3. Select **Build guided case** in the dashboard header.

The build writes two artifacts:

- `<projectName>.nuke-openfoam` — the structured project state.
- `<projectName>/` — the exported OpenFOAM case with `system/controlDict`, `system/neutroRegion/blockMeshDict`, region dictionaries, and the `0/` field set.

Building never runs the solver. The mesh is generated during the run's preprocessing step.

### Reactor and fuel references

The template catalog also lists eight reactor and fuel references: `2d-fftf`, `3d-small-esfr`, `msr`, `htgr`, `sfr`, `offbeat-fuel-pin`, `generic-pwr`, and `triso-benchmark`. They appear under **Reactor & fuel references** at the bottom of the Guided case section. Each card carries a Reactor or Fuel badge, its solver label, a description, the upstream foamForNuclear reference, and a **Reference only** badge. They have no build action: the API-built guided case is the only runnable template in this release. The gallery is reference material for the FFN tutorials; selecting a card does not build or run anything.

## Materials & nuclear data

After a build or handoff, **Materials & nuclear data** is read-only. It shows the active project's nuclear-data name, zone names, energy-group and delayed-group counts, and one table row per zone with the fuel fraction and compact min / max / mean values for removal cross section, nu-fission cross section, and diffusion coefficient. The table scrolls horizontally in a narrow panel and never exposes raw dictionary text or the full cross-section vectors.

Before the first build the section is an empty state: the guided template supplies a single nuclear-data zone, and the **From OpenMC…** action prepares a handoff against the project the form will write.

### Import OpenMC nuclear data

**From OpenMC…** opens the one-shot handoff dialog. It never edits a raw OpenFOAM dictionary and never runs OpenMC or GeN-Foam.

1. Select **From OpenMC…** in **Materials & nuclear data**. The project file defaults to the built project or the guided form's target path.
2. In **OpenMC source**, set the statepoint `.h5`, the model directory (`model.xml` or the legacy `geometry.xml`/`materials.xml`/`settings.xml` set), and the nuclear-data state name (default `openmc`).
3. In **Groups**, set the energy group edges in eV (default `0, 0.625, 20e6`), the delayed neutron group indices (default `1,2,3,4,5,6`), the scattering matrix order (P1–P6, default P6), and whether to use prompt nu-fission cross sections.
4. In **Zones**, map each OpenMC cell, material, or universe onto a foamForNuclear zone. Leave the domain type on **Auto-detect** to resolve the name across all three kinds. Each row carries a fuel fraction from 0 to 1. Use **Add zone row** and the row's remove button to change the list.
5. Select **Preview**. The preview is read-only: it reports the converted zones with group counts and removal, nu-fission, and diffusion min / max / mean ranges, plus any findings.
6. **Apply** stays disabled until a preview succeeds without error findings. Apply writes `<stem>.openmc.nuke-openfoam` beside the original project, never overwrites the original, and does not start the solver. The dashboard switches to the patched project and shows the new nuclear-data summary.

If foamForNuclear or OpenMC is missing from the selected environment, the preview reports structured `openfoam.missing-*` findings instead of failing.

## Run and summarize

Above the Run section, **Run readiness** lists four compact checks: Environment, Project, Case directory, and Log & artifacts. Pending checks stay muted; an incomplete toolchain, a failed environment check, or a run without artifacts is called out without repeating the action gate reasons.

1. Select **Run case** in the dashboard header.
2. The bridge rebuilds the case from the active project state, runs `blockMesh`/preprocessing, and launches GeN-Foam. After an OpenMC handoff the active project is the patched `*.openmc.nuke-openfoam` copy, so the run uses the imported nuclear data.
3. The **Run** section reports k-eff, power when present, the trailing solver log, and artifact buttons for the files that exist.

Each artifact row is a button. Select it to open the file through the standard IDE opener: XDMF, VTKHDF, and VTX field exports open in the native field viewer, and other files open in their default editor. Hover or focus a row to see the full path; if opening fails, the dashboard shows an inline error.

The **Results** section summarizes the built case directory without rerunning it: k-eff, power, the latest initial residual per equation, and the log/CSV/VTK artifact list. Its artifact rows open the same way. Use **Summarize results** in the header after a run or after reopening the case externally.

A completed run writes `log.GeN-Foam`, time folders with `uniform/reactorState`, and any CSV/VTK files produced by the case. Missing logs or k-eff values appear as findings rather than silent empty results.

## Sweep and compare (session only)

**Sweeps & comparison** plans a bounded sweep over one guided parameter: slab height, fuel fraction, or end time.

1. Pick the **Sweep parameter**.
2. Enter up to five unique comma-separated values. Slab height and end time must be positive; the fuel fraction stays between 0 and 1.
3. Select **Plan sweep**. The plan table lists each variant's value, its `<projectName>-sweep-N` project, and its status. Planning never builds or runs a case.
4. Select **Run sweep** when the environment is ready. The dashboard builds each variant through the same guided form and output directory, runs GeN-Foam for it, and records k-eff and power. The first failed build or run stops the sweep, keeps the completed rows, and shows the error.
5. **Session comparison** compares k-eff against the first successful variant. The table is a session surface: no run-history file or exported comparison is written, and closing the dashboard discards it.

**Run sweep** stays disabled until the environment is ready, a plan exists, and a workspace is open. It also waits while a single-case build, run, or summary is active. The guided form's project name is the base for each variant, and the other guided parameters stay fixed.

## Project format

`.nuke-openfoam` is JSON with schema version `0.1.0`:

```json
{
  "version": "0.1.0",
  "state": {
    "metadata": { "name": "Guided 1D slab", "created": "...", "modified": "..." },
    "solver": "GeN-Foam",
    "templateId": "slab-1d-1g",
    "mesh": { "kind": "blockMesh", "region": "neutroRegion", "length": 1.5, "crossSection": [0.1, 0.1], "cells": 150 },
    "nuclearData": { "stateName": "reference", "zones": [] },
    "boundaryConditions": [],
    "run": {
      "endTime": 1,
      "deltaT": 1e-9,
      "writeInterval": 1,
      "writeControl": "adjustableRunTime",
      "adjustTimeStep": true,
      "processes": 1
    },
    "artifacts": {}
  }
}
```

The project stores structured values only. OpenFOAM dictionaries are generated by the bridge and are never edited by hand in the IDE.

## Next steps

- [Coverage and Limitations](coverage.md) for the supported physics and explicit boundaries.
- [Troubleshooting](#troubleshooting) below for common environment failures.

## Troubleshooting

| Finding                      | Action                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| `openfoam.missing-ffn`       | Install foamForNuclear `v2512` from its source tree into the selected Python environment. |
| `openfoam.mismatch-ffn`      | Remove the other foamForNuclear version and install `v2512`.                              |
| `openfoam.missing-openfoam`  | Source the ESI OpenFOAM `v2606` environment before starting the IDE.                      |
| `openfoam.mismatch-openfoam` | Switch to ESI OpenFOAM `v2606`; other OpenFOAM lines are not supported.                   |
| `openfoam.missing-solver`    | Build GeN-Foam and put the executable on `PATH`.                                          |
| `openfoam.missing-foamlib`   | Reinstall the foamForNuclear Python package with its dependencies.                        |
| `openfoam.missing-mpi`       | Install an MPI runtime, or keep `processes` at 1.                                         |
| `openfoam.missing-openmc`    | Install OpenMC in the selected environment to read statepoints.                           |
| `openfoam.missing-project`   | Build the guided case, or point the handoff at an existing `.nuke-openfoam` file.         |
| `openfoam.openmc-tallies`    | Run OpenMC with the foamForNuclear multi-group tallies and matching group structure.      |
| `openfoam.missing-keff`      | Check the solver log; the case may not have reached a k-eff write.                        |
