# OpenFOAM Studio User Guide

OpenFOAM Studio builds and runs nuclear cases through **foamForNuclear (FFN)**. FFN provides the validated GeN-Foam and OFFBEAT physics; NukeIDE provides the structured case surface, environment check, project lifecycle, run control, and results summary.

## What you can do now

- Start on the empty-project landing page with **Browse templates**, **Open project**, or a one-click **Use template** card, then follow the Case tab's dismissible **Quick start guide** through reviewing the environment and reaching the build or run step.
- Start from a **Blank project**, save an unfinished custom case, and run a configured laminar flow case with a checked block or named Gmsh mesh.
- Build a conjugate fluid–solid channel, inspect written fields by region, and check heat balance at the interface.
- Submit authored cases through SSH or Slurm, reconnect to attempts, and download a checkpoint for local viewing or continuation.
- Open a written OpenFOAM case, plot patch metrics over time, and send a compatible snapshot to FESTIM.
- On the landing page, select **Use template** for a default-named project or **Browse templates** to choose a name. Use **New project** in the header to open the picker from a project.
- Check that the selected Python environment has foamForNuclear, ESI OpenFOAM, GeN-Foam, OFFBEAT, and MPI.
- Open, save, and reopen `.nuke-openfoam` projects with recent paths and unsaved-change protection.
- Build the guided `slab-1d-1g` slab, the reduced 2D `2d-fftf` core, or the OFFBEAT `generic-pwr` fuel rod with fixed parameter forms.
- Review the reactor and fuel references under the Case tab disclosure (SmallESFR, MSR, HTGR, SFR, the OFFBEAT fuel pin, and the TRISO benchmark). Those cards stay read-only.
- Import OpenMC nuclear data from a statepoint, auto-detect domains, preview ranges, then apply to a patched project copy.
- Stream a solver run with live phase, time, k-eff, power, residuals, and log lines; cancel it and inspect session history.
- Read k-eff, power, residual charts, and generated artifacts. Open saved FFTF and OFFBEAT fields by region and time, view XDMF/VTKHDF/VTX artifacts, or export a Markdown report. Compare saved FFTF coolant and power metrics or OFFBEAT rod metrics against a reference run.
- Open **Sweeps** to run up to five values for one guided-slab or FFTF parameter. Saved plans can resume after reopening the project.
- Ask NukeAI to summarize or validate the case, explain or diagnose the last run, preview and undo template parameter edits, and create an unsaved project through structured capabilities.

## What is not here yet

- Generic geometry or raw OpenFOAM dictionary editing.
- Buildable SmallESFR, MSR, HTGR, SFR, OFFBEAT fuel-pin, or TRISO templates.
- A bundled FFN/OpenFOAM container.
- Persistent sweep history or an exported comparison.
- NukeAI-driven run control or raw-dictionary authoring.

## Pages

- [Getting Started](getting-started.md) — install the toolchain, check the environment, open a project, build, run, and review results.
- [NukeAI](nukeai.md) — the Ask AI menu, read-only inspection, template-parameter preview/apply/undo, and project creation.
- [Coverage and Limitations](coverage.md) — supported versions, templates, physics, and explicit boundaries.
