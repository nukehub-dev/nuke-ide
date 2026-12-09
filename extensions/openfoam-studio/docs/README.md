# OpenFOAM Studio

OpenFOAM Studio is the NukeIDE surface for **foamForNuclear (FFN)**, the OpenFOAM-based GeN-Foam and OFFBEAT platform for nuclear reactor multiphysics. The extension does not edit OpenFOAM dictionaries: it builds cases through the foamForNuclear Python API and keeps a structured NukeIDE project.

## Current state

The extension ships:

- an environment probe for foamForNuclear `v2512`, ESI OpenFOAM `v2606`, the `GeN-Foam` executable, `foamlib`, and MPI;
- fixed solver and template catalogs, with a read-only **Reactor & fuel references** gallery for FFTF, SmallESFR, MSR, HTGR, SFR, the OFFBEAT fuel pin, generic PWR, and TRISO benchmarks;
- a guided one-group slab case (`slab-1d-1g`) built through the FFN API;
- an OpenMC statepoint → FFN nuclear-data handoff (**Materials & nuclear data → From OpenMC…**): map cells, materials,
  or universes onto zones, choose the energy and delayed group structure, preview removal/nu-fission/diffusion ranges,
  then apply to a patched project copy;
- a read-only **Materials & nuclear data** summary for the active project: nuclear-data state, zones, energy and delayed
  group counts, fuel fraction, and removal, nu-fission, and diffusion min/max/mean;
- a run bridge that rebuilds the case from the `.nuke-openfoam` state, runs preprocessing and GeN-Foam, and returns k-eff, power, the log tail, and artifact paths;
- a log/results summarizer for k-eff, power, and residuals;
- a **Sweeps & comparison** section that plans up to five values for slab height, fuel fraction, or end time, builds and runs each variant sequentially through the same guided form, and compares k-eff and power against the first successful run;
- artifact buttons in the Run and Results sections that open each artifact through the standard Theia opener chain, with XDMF/VTKHDF/VTX field exports in the native field viewer.

The durable artifact is `<project>.nuke-openfoam`, a JSON project with solver, template, mesh, nuclear data, boundary conditions, run settings, and artifact paths. Raw OpenFOAM dictionaries are not part of the project and are not editable through the bridge. An OpenMC apply writes `<stem>.openmc.nuke-openfoam` beside the original and switches the dashboard to that copy.

## Current limitations

- The OpenMC handoff reads an existing statepoint with foamForNuclear-compatible multi-group tallies; it does not run OpenMC transport.
- Reactor (`2d-fftf`, `3d-small-esfr`, `msr`, `htgr`, `sfr`) and fuel (`offbeat-fuel-pin`, `generic-pwr`, `triso-benchmark`) templates are listed as read-only references and cannot be built.
- No Docker bundle for FFN or OpenFOAM yet; the supported path is a local source install.
- No generic OpenFOAM case authoring, mesh generation, snappyHexMesh, or arbitrary solver dictionaries.
- Sweeps are bounded to one parameter and five values, stop at the first failed build or run, and keep their comparison in the session only; no run-history file is written.
- No NukeAI apply.

## Choose your path

**I want to install the toolchain and build the guided case**

→ Start with [Getting Started](user/getting-started.md) and [Coverage and Limitations](user/coverage.md).

**I want to develop or extend the bridge**

→ Start with the [Developer Documentation](dev/index.md).

## Documentation structure

```text
docs/
├── README.md              # You are here
├── user/                  # End-user guides
│   ├── index.md
│   ├── getting-started.md
│   └── coverage.md
└── dev/                   # Developer guides
    ├── index.md
    ├── architecture.md
    ├── python-backends.md
    └── testing.md
```

## License

The NukeIDE extension is BSD-2-Clause. foamForNuclear, GeN-Foam, OFFBEAT, and OpenFOAM are GPL-3.0; redistributing a bundled runtime carries the corresponding source and notice obligations.
