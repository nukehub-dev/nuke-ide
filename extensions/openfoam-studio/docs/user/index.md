# OpenFOAM Studio User Guide

OpenFOAM Studio builds and runs nuclear cases through **foamForNuclear (FFN)**. FFN provides the validated GeN-Foam and OFFBEAT physics; NukeIDE provides the structured case surface, environment check, project lifecycle, run control, and results summary.

## What you can do now

- Start on the empty-project landing page with **New project**, **Open project or case**, or a one-click **Use template** card, then follow the Case tab's dismissible **Quick start guide** through reviewing the environment and reaching the build or run step.
- Start from a blank draft in the **New project** picker, save an unfinished custom case, and run a configured laminar flow case with a checked block or named Gmsh mesh.
- Build a conjugate fluid–solid channel, inspect written fields by region, and check heat balance at the interface.
- Submit authored cases through SSH or Slurm, reconnect to attempts, and download a checkpoint for local viewing or continuation.
- Open a written OpenFOAM case, plot patch metrics over time, and send a compatible snapshot to FESTIM.
- On the landing page, select **Use template** for a default-named project or **New project** to choose a blank draft or template and set a name. Use **New project** in the header to open the picker from a project.
- Register an existing OpenFOAM v2606 installation in **Case → Environment**, validate its source script and foamForNuclear stack, then pin it per project or globally.
- Check that the selected Python environment has foamForNuclear, ESI OpenFOAM, GeN-Foam, OFFBEAT, and MPI.
- Open, save, and reopen `.nuke-openfoam` projects with recent paths that are checked against the filesystem and unsaved-change protection.
- Build the guided `slab-1d-1g` slab, the reduced 2D `2d-fftf` core, the reduced `3d-small-esfr` sector, the reduced `msr` molten-salt sector, the reduced `htgr` pebble-bed sector, or the OFFBEAT `generic-pwr` fuel rod with fixed parameter forms.
- Review the reactor and fuel references under the Case tab disclosure (SFR, the OFFBEAT fuel pin, and the TRISO benchmark). Those cards stay read-only.
- Import OpenMC nuclear data from a statepoint, auto-detect domains, preview ranges, then apply to a patched project copy.
- Stream a solver run with live phase, time, k-eff, power, residuals, and log lines; cancel it and inspect session history.
- Review a case before launch with grouped setup, runtime, mesh, and solver findings that jump to the owning field, log line, patch, or artifact.
- Read k-eff, power, residual charts, and generated artifacts. Open saved wedge-template (FFTF, SmallESFR, MSFR, HTGR) and OFFBEAT fields by region and time, view XDMF/VTKHDF/VTX artifacts, or export a Markdown report. Compare saved wedge coolant/salt/helium and power metrics, HTGR peak pebble temperature, or OFFBEAT rod metrics against a reference run.
- Review saved-run completion, convergence, conservation, and field availability as independent checks, and export a self-contained engineering report with matching JSON evidence.
- Inspect the runtime that actually launched a saved attempt — solver, launcher, process count, toolchain selection, and observed OpenFOAM/Python versions — and preview changed values before Continue.
- Run the laminar channel benchmark and a three-grid mesh-convergence study, then open a dockable run monitor and Results outline that link charts to exact written fields.
- Inspect both regions of a checked fluid–solid mesh by metric distribution, select a verified `checkMesh` cell set, and isolate the affected cells; add a temperature isosurface or inlet-seeded velocity streamlines to an exact solved write.
- Run the dedicated two-layer conduction fixture, compare it with its analytic reference, and inspect a typed heat budget for heated or fluid–solid attempts. Evaluate an integrated transient-energy balance in joules with coverage, gaps, and paired-interface checks.
- Make a managed copy of an imported case and apply reversible edits to direct numeric `system/controlDict` entries (up to 64 per change) without changing the source.
- Open **Sweeps** to run up to five values for one guided-slab or FFTF parameter. Saved plans can resume after reopening the project.
- Ask NukeAI to summarize or validate the case, explain or diagnose the last run, explain a saved sweep, preview readiness fixes, preview and undo template parameter edits, and create an unsaved project through structured capabilities. Select a mesh finding or thermal term/gap and use **Explain with AI** to read its bounded evidence and open the exact retained destination.

## What is not here yet

- Generic geometry or raw OpenFOAM dictionary editing beyond the editable-copy numeric `controlDict` entries.
- Buildable SFR, OFFBEAT fuel-pin, or TRISO templates.
- A bundled FFN/OpenFOAM container. (The managed OpenFOAM/FFN clone-and-build installer does exist; see [Toolchains](toolchains.md).)
- NukeAI-driven run control or raw-dictionary authoring.
- Qualification of SSH/Slurm and live NukeAI providers without a configured target.

## Pages

- [Getting Started](getting-started.md) — install the toolchain, check the environment, open a project, build, run, and review results.
- [Run Review](run-review.md) — grouped findings, precise navigation targets, launch estimates, and saved-run assessments.
- [Run Monitor and Outline](run-monitor.md) — dockable charts, pinned comparison, exact-write links, and Results navigation.
- [Toolchains](toolchains.md) — register an existing OpenFOAM installation, validate it, and pin a logical toolchain per project or globally.
- [Runtime Evidence](runtime-evidence.md) — attempt-owned solver, launcher, distribution, version, and Python bridge observations, plus the Continue comparison.
- [Mesh Inspection](mesh-inspection.md) — both checked regions, quality distributions, verified `checkMesh` cell sets, and thresholded selection in the native viewer.
- [Derived Views](derived-views.md) — temperature isosurfaces, inlet-seeded velocity streamlines, named views, and exact-write restore.
- [Benchmarks and Reports](benchmarks.md) — the laminar channel benchmark, three-grid GCI, and engineering report export.
- [Thermal Validation and Heat Budgets](thermal-validation.md) — the two-layer conduction fixture, analytic benchmark, legacy watt budget, and integrated joule budget with the transient slab reference.
- [Editable Copies](editable-copies.md) — managed copies of imported cases and reversible numeric `controlDict` edits.
- [NukeAI](nukeai.md) — the Ask AI menu, read-only inspection, finding, study, mesh, and thermal evidence explanations, run-plan and view proposals, template-parameter preview/apply/undo, and project creation.
- [Coverage and Limitations](coverage.md) — supported versions, templates, physics, and explicit boundaries.
