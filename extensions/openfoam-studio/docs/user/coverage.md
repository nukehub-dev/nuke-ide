# Coverage and Limitations

OpenFOAM Studio is a constrained nuclear case workbench around foamForNuclear. It is not a general OpenFOAM editor.

## Supported line

| Component      | Supported version | Notes                                                    |
| -------------- | ----------------- | -------------------------------------------------------- |
| foamForNuclear | `v2512`           | Python API at `pythonapi/foamForNuclear`.                |
| OpenMC         | `0.15` or newer   | Optional; only the statepoint handoff reads it.          |
| OpenFOAM       | ESI `v2606`       | `WM_PROJECT_VERSION=v2606`; other lines are rejected.    |
| GeN-Foam       | built from FFN    | Must be on `PATH` as `GeN-Foam`.                         |
| foamlib        | FFN dependency    | Reported by the environment probe.                       |
| MPI            | optional          | `mpirun` enables `processes > 1`; serial runs need none. |

## Covered workflow

- Dashboard sections: Environment, Guided case (with read-only reactor and fuel references), Materials & nuclear data, Run, Results, and Sweeps & comparison.
- Environment probe for foamForNuclear, OpenFOAM, GeN-Foam, foamlib, and MPI.
- Solver catalog: `diffusionNeutronics`, `SP3Neutronics`, `SNNeutronics`, `adjointDiffusion`, `pointKinetics`, `onePhase`, `twoPhase`, `compressibleInterFoam`, `rhoPimpleFoam`, and `offbeat`.
- Template catalog: guided `slab-1d-1g`; reference-only `2d-fftf`, `3d-small-esfr`, `msr`, `htgr`, `sfr`, `offbeat-fuel-pin`, `generic-pwr`, and `triso-benchmark`.
- Guided case build through the FFN API: structured block mesh, one nuclear-data zone, flux field with boundary conditions, `diffusionNeutronics`, steady-state ddts, and `GeN-Foam` time controls.
- Run from `.nuke-openfoam`: rebuild, export, preprocessing, solve, and k-eff/log/artifact collection.
- Results summary from an existing case: k-eff, power, latest initial residual per equation, and artifact paths.
- Bounded sweep and session comparison: plan up to five values for slab height, fuel fraction, or end time; build and run each `<project>-sweep-N` variant in order; record k-eff, power, status, and delta versus the first successful run. The first failed build or run stops the sweep and keeps completed rows.
- OpenMC to FFN nuclear-data handoff through **Materials & nuclear data → From OpenMC…**: select cells, materials,
  or universes by name, map them onto FFN zone names with fuel fractions, set energy/delayed groups, state name,
  scattering order, and prompt nu-fission, preview removal/nu-fission/diffusion ranges, then apply to a patched
  `.nuke-openfoam` copy with provenance. The apply never overwrites the original and never runs OpenFOAM; the
  dashboard switches to the patched copy.
- Project validation: solver and template identity, positive mesh/run values, matching group-vector lengths, unique patch names, supported boundary classes, and non-empty provenance paths when present.

## Explicit limitations

- The OpenMC handoff requires the statepoint's foamForNuclear multi-group tallies and matching energy and delayed group vectors. It does not run OpenMC transport; it only reads an existing statepoint.
- Reactor and fuel templates (`2d-fftf`, `3d-small-esfr`, `msr`, `htgr`, `sfr`, `offbeat-fuel-pin`, `generic-pwr`, `triso-benchmark`) are read-only catalog references; they cannot be built.
- OFFBEAT is listed in the solver catalog and carries the fuel references, but no fuel-performance template is buildable.
- No Docker image with FFN or ESI OpenFOAM; the supported path is a local source install.
- No generic OpenFOAM authoring: arbitrary dictionaries, solver modules, mesh tools, snappyHexMesh, and shell commands are outside the contract.
- Sweeps are bounded to one parameter and five values. They stop at the first failed build or run, and the comparison is session-only: no run-history file, persistent project field, or exported comparison is written.
- No NukeAI apply.
- The FFN Python API is beta. The bridge is pinned to `v2512` and validates its calls against the guided case.

## Readiness rules

- **Environment ready**: foamForNuclear and foamlib import, OpenFOAM is ESI `v2606` with a valid `WM_PROJECT_DIR`, and `GeN-Foam` is on `PATH`. MPI remains optional; a missing MPI runtime only disables parallel runs.
- **Build guided case**: requires foamForNuclear. It does not require OpenFOAM, GeN-Foam, or MPI because it only exports the case.
- **Run case**: requires a ready environment and a validated `.nuke-openfoam` project.
- **Summarize results**: reads the case directory and log; it never launches the solver.
- **Run sweep**: requires a planned sweep, a ready environment, a valid guided form, and a workspace output directory. It runs sequentially with the single-case actions and stops at the first failed build or run.
- **OpenMC handoff**: requires OpenMC and foamForNuclear in the selected environment, a validated project, a readable statepoint, and a model XML matching that statepoint. It does not require OpenFOAM, GeN-Foam, or MPI because it only converts tallies into project data.

## License boundary

The extension itself is BSD-2-Clause. foamForNuclear, GeN-Foam, OFFBEAT, and OpenFOAM are GPL-3.0. A distributed image that bundles them must carry the corresponding source, notices, and license text; the local source install documented in [Getting Started](getting-started.md) keeps that obligation with the user.
