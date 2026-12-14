# OpenFOAM Studio

OpenFOAM Studio manages guided foamForNuclear reactor and fuel cases, structured OpenFOAM flow and heat-transfer cases, and external case output. The workbench stores a structured NukeIDE project and generates the solver files behind Build and Run.

## Current state

The extension ships:

- an empty-project landing page with **New project** (blank draft or template picker), **Open project or case**, **Create with AI**, and the Starter templates gallery;
- a five-tab workbench (**Case**, **Materials & Nuclear Data**, **Run**, **Results**, **Sweeps**) with a persistent project header and an inline environment checklist;
- a dismissible **Quick start guide** for setup and saving, a Run **Next step** card, and Results report and comparison guidance;
- `.nuke-openfoam` project open/save/reopen, recent paths, validation, dirty state, and a project open handler;
- an environment checklist for foamForNuclear `v2512`, ESI OpenFOAM `v2606`, GeN-Foam, OFFBEAT, `foamlib`, MPI, and optional OpenMC;
- a toolchain manager dialog that registers an existing OpenFOAM tree, validates it, and pins a logical id per project or globally; when no suitable tree exists, its **Install in terminal** / **Repair in terminal** actions run the managed installer, which downloads, clones, and builds OpenFOAM and foamForNuclear under the NukeIDE toolchain root;
- attempt-owned runtime evidence for saved runs, recording the solver, launcher, process count, applied toolchain, and observed OpenFOAM/Python versions, plus a Continue comparison;
- buildable guided `slab-1d-1g`, reduced 2D `2d-fftf`, reduced `3d-small-esfr`, reduced `msr`, reduced `htgr`, and OFFBEAT `generic-pwr` templates with fixed parameter forms;
- read-only reference cards for SFR, the OFFBEAT fuel pin, and the TRISO benchmark;
- an OpenMC statepoint → FFN nuclear-data handoff with domain auto-detection, preview, and a patched project copy;
- streamed run status/log/residuals with cancellation and session run history;
- a pre-launch Run Review with grouped, navigable setup, runtime, mesh, and solver findings and saved-run completion, convergence, conservation, and field-availability checks;
- a dockable run monitor and Results outline that chart residuals and Courant number and link samples to exact written fields;
- a docked regional mesh inspector with per-region artifacts, logs, Gmsh zones, and verified `checkMesh` cell sets;
- temperature isosurfaces, inlet-seeded streamlines, named views, and reversible imported-case copies with editable numeric `system/controlDict` entries;
- an analytic two-layer conduction fixture and integrated transient-energy budgets in joules with coverage, gaps, and paired-interface checks;
- a laminar channel benchmark, three-grid mesh-convergence analysis, and a self-contained engineering HTML report with matching JSON evidence;
- Results metrics, residual and history charts, artifact opening, and portable Markdown report export;
- a **Sweeps** planner with saved guided-slab and FFTF runs, retries, and comparison export;
- a header **Ask AI about this case** menu with read-only case, environment, run, and sweep inspection, readiness-fix previews, plus confirmed template-parameter and project-creation writes, scoped session undo, and a hard no-raw-authoring boundary;
- contextual NukeAI explanations for a selected mesh finding or thermal term/gap with a revalidated link back to the exact retained evidence;
- a saved-field picker for the wedge templates (FFTF, SmallESFR, MSFR, HTGR) and OFFBEAT with region and time selection;
- laminar and heated flow cases with checked block and named Gmsh meshes and local MPI;
- OpenMC spatial heating, mass and sensible heat histories, and continuation from saved custom run times;
- conjugate heat transfer across a shared fluid–solid interface with regional fields and heat balance;
- per-project Python, OpenFOAM, and remote runtime settings;
- custom runs through SSH or Slurm with saved attempts and selective checkpoint downloads;
- external results with scalar and vector fields, patch history, CSV and a FESTIM snapshot handoff;
- artifact buttons that open XDMF/VTKHDF/VTX fields in the native field viewer.

The durable artifact is `<project>.nuke-openfoam`. It stores template parameters, custom case inputs, or a reference to an external case. Raw OpenFOAM dictionaries are not part of the project and are not editable through the bridge. An OpenMC apply writes `<stem>.openmc.nuke-openfoam` beside the original and switches the dashboard to that copy.

## Current limitations

- The OpenMC handoff reads an existing statepoint with foamForNuclear-compatible multi-group tallies; it does not run OpenMC transport.
- `2d-fftf` is a fixed reduced wedge core, not the full FFTF LOFWOS loop. `3d-small-esfr` is a fixed reduced sector, not the full 3D Gmsh assembly mesh. `msr` is a fixed reduced wedge sector, not the closed tutorial salt loop. `htgr` is a fixed reduced pebble-bed sector, not the Gmsh pebble mesh with Serpent-mapped power. `generic-pwr` is a fixed 2D r-z rod.
- SFR, OFFBEAT fuel-pin, and TRISO templates are read-only references and cannot be built.
- No Docker bundle for FFN or OpenFOAM yet; the supported paths are a registered existing tree and the managed local source installer.
- Toolchain registration only records an existing OpenFOAM v2606 tree and does not modify it; the managed installer (Install/Repair in terminal) downloads, clones, and builds ESI OpenFOAM v2606 and foamForNuclear v2512 under the NukeIDE toolchain root. Windows source scripts require WSL or a container.
- Authored custom cases use `icoFoam`, `buoyantPimpleFoam`, or `chtMultiRegionFoam` on a rectangular fluid–solid channel or a named conformal Gmsh mesh, with local MPI. Spatial OpenMC heating uses rectangular blocks or checked first-order tetrahedral Gmsh meshes in the single-region heated profile.
- Sweeps run up to five values for one parameter. Completed attempts can be reopened in Results.
- NukeAI has no run control and no raw authoring: it cannot start or cancel a solver, edit OpenFOAM dictionaries or case files, run shell commands, pass arbitrary solver input, or run OpenMC transport.
- The channel benchmark is an analytic laminar reference for the supported `icoFoam` channel shape; it does not certify arbitrary geometries, turbulent models, or nuclear templates.
- The mesh-convergence analysis requires three comparable spatial refinements of the same geometry, physics, and evaluation write; strongly anisotropic or independently refined regional meshes report an unavailable reason.
- Saved-attempt runtime evidence is qualified for local guided and custom runs. Remote observation is exercised through a fake SSH/Slurm transport; live remote qualification requires a configured disposable target.

## Choose your path

**I want to install the toolchain, build a case, and run it**

→ Start with [Getting Started](user/getting-started.md) and [Coverage and Limitations](user/coverage.md).

**I want to develop or extend the bridge**

→ Start with the [Developer Documentation](dev/index.md).

## Documentation structure

```text
docs/
├── README.md                  # You are here
├── user/                      # End-user guides
│   ├── index.md
│   ├── getting-started.md
│   ├── toolchains.md
│   ├── runtime-evidence.md
│   ├── run-review.md
│   ├── run-monitor.md
│   ├── mesh-inspection.md
│   ├── thermal-validation.md
│   ├── derived-views.md
│   ├── editable-copies.md
│   ├── benchmarks.md
│   ├── nukeai.md
│   └── coverage.md
└── dev/                       # Developer guides
    ├── index.md
    ├── architecture.md
    ├── python-backends.md
    ├── runtime-provenance.md
    └── testing.md
```

## License

The NukeIDE extension is BSD-2-Clause. foamForNuclear, GeN-Foam, OFFBEAT, and OpenFOAM are GPL-3.0; redistributing a bundled runtime carries the corresponding source and notice obligations.
