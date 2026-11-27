# Python Backends

Conventions for the extension's Python services (`python/festim_service.py` and `python/validate_festim_case.py`).

## Contract

- `#!/usr/bin/env python3` with `_SCRIPT_DIR` and `sys.path` injection so `tests/python/conftest.py` can import top-level service modules.
- Heavy imports (`festim`, `dolfinx`) stay lazy — inside functions or `try` → `HAS_FESTIM` / `HAS_DOLFINX` flags — so both services remain importable in the minimal profile (`pytest` + `numpy`).
- Progress goes to stderr; stdout carries exactly one JSON object (`{"success": bool, "error"?, "traceback"?}`).
- `main` parses `--request <file.json>` (written beside the working directory by the backend and unlinked in `finally`); cheap validation (request shape, file presence) runs before the dependency guard so minimal-profile errors are profile-independent.

## Dependency handling

- `src/common/packages.json` is the single source of truth (groups `core` and `health`); `src/common/packages.ts` exposes typed `FESTIM_CORE_PACKAGES` / `FESTIM_HEALTH_PACKAGES`. Shared entries match `nuke-core`'s `package-registry.json` spec-for-spec.
- Dependency-absence tests force absence (`monkeypatch.sys.modules` to `None` or `HAS_*` to `False`), never assume the ambient environment lacks the dependency.
- `festim` binary resolution goes through the selected Python environment (`nuke-core` environment detection → import probe), never a hard-coded interpreter.
- Runs stay serial (`mpirun -np 1`); the validator refuses `processes > 1` with a parallel-truncation explanation (profile/CSV dedup) instead of silently dropping profile points.

## Validator operations

`validate_festim_case.py` mirrors the FESTIM constructor/setter errors as severity-coded findings (cause + fix) over the 1D permeation state:

| Check         | Rule (error string mirrors upstream)                                                                                                                                                                                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ids           | `id != 0`, unique per namespace (volume vs surface separate)                                                                                                                                                                                                                                                         |
| Mesh          | `Mesh1D` vertices sorted strictly ascending, at least two per block; `coordinate_system` restrictions (spherical 1D-only, cylindrical 1D/2D-only); borders tile the mesh contiguously (`check_borders`)                                                                                                              |
| Materials     | `D_0`/`E_D` required floats or per-species maps (paired keys equal); solubility-law units column; Sievert≠Henry conversion warning; thermal triple required by heat problems                                                                                                                                         |
| Values        | `t`-only callables must return `float`/`int`; `x`/`T` in a `t`-only slot raises the upstream `ValueError` wording; spatial expressions need `ufl` (Python `if` only on `t`)                                                                                                                                          |
| Reactions     | `p_0`/`E_p` rules (product requires backward, no product forbids it); `arg_to_species` double-mapping error + unused-key warning; `half_life` > 0 with `ln2/t½`; duplicates = stoichiometry                                                                                                                          |
| Sources / ICs | Implantation `sigma` > 0 with the `ufl` Gaussian note; `HeatSource` temperature dependence rejected; initial-condition `t` rejected                                                                                                                                                                                  |
| BCs           | Surface must exist; flux/sign conventions per class; float `pressure` + `pressure` callable dispatch (`x`/`t`/`T`) for `SievertsBC`/`HenrysBC`; `GasSpecies` live pressures couple weakly with a penalty (real-space unknown; spatial enclosed values refused); weak enforcement needs an explicit penalty (~10–100) |
| Enclosures    | `volume` > 0; `species` ≥ 1; `temperature` constant/`t`-only; `gas_constant` `k_B_SI                                                                                                                                                                                                                                 | R`; surfaces list-vs-dict area measurability; openings `Value`-wrapped positive-in; `EnclosureConnection`exactly-2 species; steady lone`PrescribedFlowRate` gases refused (pressure undetermined) |
| Interfaces    | Exactly two subdomains; penalty/Nitsche `penalty_term`; `InterfaceReaction` side assignment; `k_plus`/`k_minus` detailed-balance pre-flight (equilibrium-ratio warning); duplicate species squared                                                                                                                   |
| Manifolds     | Codim-1/codim-2 `dim` authors; tangential transport; wholly-interior/exterior placement; `ft=None` → Dirichlet refusal; `OutflowBC` allowed on codim-2; integral-only exports; manifold⇔interface facet overlap rejected                                                                                             |
| Heat          | Standalone guards (`HeatSource` only, `FixedTemperatureBC` / `HeatFluxBC` only, single `InitialTemperature`); steady handoff same-mesh (`heat.u`); coupled transient equal `finalTime`, `dt = min(...)`, Discontinuous/ChangeVar refused                                                                             |
| Solver        | Transient requires positive `finalTime` and `stepsize.initialValue`; `elementImmobile` (`CG`/`DG`/`P→CG`); `convergenceCriterion` (`residual`/`incremental`); `petsc_options` JSON passthrough (SNES keys still from `Settings`)                                                                                     |
| Exports       | Derived CSV names end `.csv`/`.txt` with a `t(s)` header; field formats `vtx`/`vtkhdf`/`xdmf`/`checkpoint` (`checkpoint` = restart input only); `ReactionRateExport` direction `both                                                                                                                                 | forward                                                                                                                                                                                           | backward`; `GasPressure`enabled with enclosures (field`GasSpecies`, Pa) |

Findings return through `validate` (`ValidateRequest`/`ValidateResult`) with `summary` counts; the frontend mirrors the same rules inline (cause + fix, never silent drop). Scoped AI previews (including the mesh and enclosure scopes) run the same `validateFestimState` over the candidate state before storing a proposal, so a preview never diverges from the backend messages.

## RPC surface

The backend service (`src/node/festim-backend-service.ts`) exposes `validate`, `generateModelPy`, `runCase`, `cancelJob`, and `healthCheck`; `python-exporter.ts` stays pure on the frontend and the backend writes the file. `cancelJob` kills the process group; `onStop` kills all jobs. Timeouts, log tails, and artifact globs follow the shared job-service pattern (`workingDirectory`, `command`, `env`, `artifacts`). The Results tab drives generate → run → cancel through `FestimFrontendService` and caps the displayed tail (1 MB backend cap, 20k-char UI window).
