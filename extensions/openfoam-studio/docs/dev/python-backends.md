# Python Backends

`python/ffn_service.py` is the only process that imports foamForNuclear. It is a one-shot JSON service: one `--request <file.json>`, exactly one JSON object on stdout, progress on stderr.

## Contract

- The module imports without foamForNuclear. `HAS_FFN` is a `find_spec` probe, and the upstream import is lazy.
- `main()` reads the request, redirects library stdout to stderr for the operation, then prints the single result object to the real stdout.
- A malformed request or a failed operation still prints one JSON object and exits non-zero.
- Every result carries `success`, `findings`, and an optional `error`. Build, run, and summary results also carry their operation-specific fields.
- Request validation runs before dependency gates, so missing `projectName`, `templateId`, `outputDirectory`, project file, or case directory is reported identically in every profile.
- The bridge never accepts raw OpenFOAM dictionaries or shell commands.

## Operations

| `operation`                | Required input                                                                              | Result fields                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `checkEnvironment`         | none                                                                                        | `ready`, interpreter, FFN/OpenFOAM/GeN-Foam/foamlib/MPI state, `missing`, findings     |
| `listSolvers`              | none                                                                                        | fixed solver catalog with `available`                                                  |
| `listTutorials`            | none                                                                                        | fixed template catalog with `buildable`                                                |
| `buildCase`                | `outputDirectory`, `projectName`, `templateId`, `parameters`                                | `state`, `projectFile`, `caseDirectory`, `files`, findings                             |
| `runCase`                  | `projectFile`                                                                               | `keff`, `power`, `logFile`, `logTail`, `artifacts`, findings                           |
| `summarizeResults`         | `caseDirectory`                                                                             | `keff`, `power`, `residuals`, `artifacts`, findings                                    |
| `previewOpenMcNuclearData` | `projectFile`, `statepointPath`, `modelDirectory`, `energyGroups`, `delayedGroups`, `zones` | `stateName`, `energyGroups`, `precGroups`, zone summaries/ranges, findings             |
| `applyOpenMcNuclearData`   | same as preview                                                                             | `state`, `projectFile`, `patchedProjectFile`, zone summaries, `changedPaths`, findings |

Node strips `pythonCommand` from the payload, sets `operation` when absent, and resolves the interpreter through nuke-core.

## Environment probe

The probe checks:

- An actual `import foamForNuclear`, plus `importlib.metadata.version("foamForNuclear")` against `v2512`.
- `WM_PROJECT_VERSION` against ESI `v2606` and an existing `WM_PROJECT_DIR`.
- `GeN-Foam` on `PATH`.
- `foamlib` import and distribution version.
- `mpirun` on `PATH`.

`ready` is true only when foamForNuclear and foamlib import, OpenFOAM is the supported line, and GeN-Foam is on `PATH`. Missing and mismatched items become findings with stable `openfoam.*` codes; the probe itself never raises.

## Guided build

`buildCase` maps the `.nuke-openfoam` state onto the foamForNuclear API:

1. `mesh.BlockMesh(region=...)` and a cube spanning the structured cross-section and height with the axial cell count.
2. `walls` (front/back/left/right), `top`, and `bottom` faces.
3. `TimeFolder(0)` with `defaultFlux`, neutron-flux dimensions, an initial field, and the project boundary conditions.
4. `NeutronicsSolver(region=..., solver="diffusionNeutronics", mesh=...)` with `ddtSchemes["default"] = "steadyState"`. The default flux is bound to the solver's `fields` and `timeFolder` so the pinned API exports the initial field and the reactor-state file.
5. `NuclearDataState` / `NuclearDataZone` from the project zone data.
6. `Case(caseFolder=...)`, `solvers`, `timeFolders`, and `settings` (`GeN-Foam`, end time, time step, write control/interval, adaptive stepping).
7. `export_to_openfoam()`.

Parallel cases set `decomposeParDict.numberOfSubdomains` before export. The build writes `<outputDirectory>/<projectName>.nuke-openfoam` and `<outputDirectory>/<projectName>/`, then returns the state and the generated file list. It never runs preprocessing or the solver.

The default guided parameters are the 1.5 m, 150-cell, 0.1 m × 0.1 m slab with the tutorial one-group cross sections, six delayed groups, and `endTime=1`, `deltaT=1e-9`, `writeControl=adjustableRunTime`, `writeInterval=1`, `runTimeModifiable=True`, `adjustTimeStep=True`.

## Guided run

`runCase` reads and validates `.nuke-openfoam`, checks the environment is ready, rebuilds the case from state, exports it, and calls `ffn.run(model, is_preprocessing=True)`. It does not accept a command string.

k-eff comes from `model.keff()` when the reactor-state file is readable, then from the last `keff = ...` line in `log.GeN-Foam`, then from the latest `uniform/reactorState` file. Power and residuals come from the log. Artifacts include the case directory, log, reactor-state files, and existing CSV/VTK files, bounded to 250 entries. A failed run still returns the log tail and artifacts found so far.

## Results summary

`summarizeResults` reads `log.GeN-Foam` (or an explicit log path) and returns the last k-eff and power values plus the latest `Initial residual` per equation label from `Solving for <label>, Initial residual = <value>` lines. Missing logs or k-eff values return findings rather than exceptions.

## OpenMC nuclear-data handoff

`previewOpenMcNuclearData` and `applyOpenMcNuclearData` convert selected OpenMC domains into foamForNuclear `NuclearDataZone` arrays with `NuclearDataZone.read_from_openmc`.

The handoff:

1. Validates the request before any dependency gate: project and statepoint paths, model directory, finite strictly increasing energy edges (at least two), positive unique delayed groups, unique non-empty FFN zone names, domain names, `domainType` (`cell`, `material`, `universe`), fuel fractions from 0 to 1, `stateName`, `scatteringMatrixNumber` (1-6), and `isPrompt`.
2. Reads and validates the `.nuke-openfoam` state. Nuclear-data findings are ignored because the handoff replaces that section; other findings block the operation.
3. Requires `foamForNuclear` and `openmc` in the selected interpreter and returns `openfoam.missing-ffn` or `openfoam.missing-openmc` otherwise.
4. Loads the model from `model.xml` (`openmc.Model.from_model_xml`) or the legacy `geometry.xml`/`materials.xml`/`settings.xml` set (`openmc.Model.from_xml`). A missing or unreadable model returns `openfoam.openmc-model`.
5. Reads `openmc.StatePoint(statepointPath)` and links a summary so OpenMC MGXS can resolve domains. A `summary.h5` next to the statepoint or in the model directory is used when present; otherwise the model geometry supplies the cell, material, and universe lookups and an `openfoam.openmc-summary` info finding records the fallback.
6. Resolves each selected name as a cell, material, or universe. An explicit `domainType` limits the search; without one, a name matching more than one kind or more than one entity is refused as ambiguous. The model root universe is the FFN `rootDomain`.
7. Builds `openmc.mgxs.EnergyGroups` from the edges and calls `NuclearDataZone.read_from_openmc` for each selection with the linked statepoint, delayed groups, root domain, and the supported `scatteringMatrixNumber`/`isPrompt` options. Unreadable or missing tallies return `openfoam.openmc-tallies`. The pinned FFN API always reads scattering matrices P0-P5, so keep `scatteringMatrixNumber` at 6; a lower request falls back to the full read and adds an `openfoam.openmc-scattering-order` info finding. `isPrompt` must match how the OpenMC tallies were generated.
8. Serializes the FFN list-like attributes (`NonUniformList`, `Matrix`) into finite JSON arrays: `fuelFraction`, `removalXS`, `nuFissionXS`, `powerXS`, `scatteringMatrixP0`, `discFactor`, `chiPrompt`, `chiDelayed`, `inverseVelocity`, `diffusionCoefficient`, `integralFlux`, `decayConstant`, and `delayedFraction`. Raw FFN dictionaries are never written.

The preview returns zone name, fuel fraction, group counts, and min/max/mean ranges for removal, nu-fission, and diffusion. It writes nothing. The apply writes a patched `<stem>.openmc.nuke-openfoam` beside the original, records `nuclearData.provenance` (`source: openmc`, statepoint path, model directory, state name), updates `metadata.modified`, and returns the state plus changed paths. It never overwrites the original project and never runs OpenFOAM.

The real-profile test is gated by `NUKE_E2E_FFN=1` plus `NUKE_E2E_FFN_OPENMC_STATEPOINT` (statepoint path) and `NUKE_E2E_FFN_OPENMC_MODEL` (model XML path or directory). It skips cleanly when any is unset.

## Why no raw dictionaries

The project schema is the stable contract; foamForNuclear owns the OpenFOAM file layout. Keeping dictionaries out of the project means the bridge can follow the pinned FFN API without exposing a second, fragile authoring surface.

## Dependencies

The extension does not add foamForNuclear to a package registry entry. FFN and OpenFOAM are system/source installs, and the selected nuke-core interpreter is probed for them. See [Coverage and Limitations](../user/coverage.md) for the supported line.
