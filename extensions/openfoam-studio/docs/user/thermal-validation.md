# Thermal Validation and Heat Budgets

OpenFOAM Studio compares a saved two-layer conduction attempt with an independent steady analytic profile and reports a typed heat budget for heated or conjugate attempts. The reference is a closed-form series-resistance calculation, not a solver assertion: it never claims that an arbitrary OpenFOAM case succeeded.

## Thermal benchmark

The bundled **Steady two-layer conduction** benchmark is a dedicated serial `chtMultiRegionFoam` fixture. Two solid regions are stacked through the thickness, the outer faces are fixed, the sides are adiabatic, and the interface is coupled. There is no volumetric source and no advection.

| Item                    | Layer A            | Layer B            |
| ----------------------- | ------------------ | ------------------ |
| Thickness               | `0.010 m`          | `0.020 m`          |
| Conductivity            | `2 W/(m·K)`        | `0.5 W/(m·K)`      |
| Through-thickness cells | `4`                | `8`                |
| Outer face              | `400 K` hot        | `300 K` cold       |
| Interface               | `layerA_to_layerB` | `layerB_to_layerA` |

The reference area is `0.01 m²`, the cross-section is `0.1 m × 0.1 m`, and the steady window is `400–800 s` with the evaluated write at `800`. The committed case runs in about one second on the reference workstation.

The analytic targets are:

```text
R_A = L_A / k_A = 0.005 K·m²/W
R_B = L_B / k_B = 0.040 K·m²/W
q'' = (T_hot − T_cold) / (R_A + R_B) = 2222.222 W/m²
T_interface = T_hot − q'' · R_A = 388.889 K
Q = q'' · reference_area = 22.222 W
```

Flux density and heat rate are signed **from hot to cold**. Cell-centre temperatures are compared at their actual written positions. The interface temperature is read from the paired patches; both sides must agree within tolerance before the row is compared. A qualified interpolation is accepted only when the measurement names its source.

### What the card shows

**Results → Thermal benchmark → Evaluate thermal benchmark** reads one exact write from the selected saved attempt:

- the measured and predicted temperature at every cell centre, with absolute and normalized error;
- the interface temperature and the paired patch values;
- the signed heat flux density and heat rate, with the reference area;
- the reference method, equations, provenance, assumptions, limitations, units, tolerance, write, window, and exact source for each row;
- a check list that names why a comparison is unavailable.

The verdict is one of:

| Verdict    | Meaning                                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Passed     | Every required row is present and within its absolute or relative tolerance.                                                       |
| Failed     | A present comparison is outside tolerance.                                                                                         |
| Incomplete | A required input, write, window, paired interface side, unit, or profile is missing or incompatible. Present rows are still shown. |

A row passes when the absolute error is within the absolute tolerance **or** the relative error is within the relative tolerance. The reviewed tolerances for the committed fixture are `0.05 K` or `0.1%` for temperatures, `0.05 W/m²` or `0.5%` for flux, and `0.001 W` or `0.5%` for heat rate. A near-zero driving-difference companion fixture exercises the tiny-flux case without dividing by a near-zero reference.

### Qualification

The committed fixture was built and run with ESI OpenFOAM `v2606` (`chtMultiRegionFoam`). The measured 800 s values were:

| Quantity              | Analytic           | Measured           |
| --------------------- | ------------------ | ------------------ |
| Interface temperature | `388.888889 K`     | `388.888885 K`     |
| Heat flux density     | `2222.222222 W/m²` | `2222.222156 W/m²` |
| Heat rate             | `22.222222 W`      | `22.222222 W`      |

The maximum cell-centre absolute error was below `2e-5 K` in the stored double-precision field and below `2e-5 K` after the field reader's float precision. The 400 s and 800 s inventories were identical within solver precision, so the steady storage rate was zero.

The committed evidence is `extensions/openfoam-studio/tests/fixtures/thermal-conduction/two-layer-steady.json`; it records the solver version, mesh, boundary conditions, exact writes, observed values, errors, tolerances, and verdict. The real-solver test is opt-in:

```bash
NUKE_E2E_OPENFOAM_THERMAL=1 \
PYTHONPATH=extensions/openfoam-studio/python \
python -m pytest extensions/openfoam-studio/tests/python/test_openfoam_thermal_benchmark.py -q
```

## Heat budgets

The **Heat budget** card evaluates a whole case or one region from attempt-owned measurements. Changing the exact write, mode, or time window clears the result. Select **Evaluate heat budget** to read the new selection. The write pickers show common temperature writes for the case regions.

- **External boundary** heat, positive into the region. The budget uses solver wall heat reports and the sensible heat carried through open patches. That flow term uses signed mass and mass-weighted temperature flux, constant heat capacity, and the saved inlet reference temperature.
- **Paired interface** heat. A whole-case balance counts the pair once and cancels the internal transfer; a region balance counts its own interface side.
- **Volumetric source** power, positive into the region.
- **Storage release** rate, `−dU/dt`, from two compatible inventory writes. The inventory method is shown with the value; integrated energy is shown in joules only when that method is identified.

Two evaluation labels stay separate:

- **Instantaneous read** uses boundary and source terms at one exact write and excludes storage.
- **Time-window balance** adds the storage release rate between two exact writes. The interval must be positive and the inventory writes must be compatible.

The residual is the sum of the counted signed terms in watts. It passes when its magnitude is within the absolute floor or the relative tolerance of the largest counted contribution. The card lists each term's state, signed value, unit, sign convention, exact write or window, source, and whether it is counted or contextual. Standalone heated cases read their material properties from the case's root `constant/` directory. Fluid–solid cases read them per region.

Unavailable coverage is explicit. A missing external boundary, unknown source, one-sided interface pair, ambiguous write alias, duplicate inventory, incompatible unit, non-positive interval, or unidentified integration method produces a named gap and an **Incomplete** residual. A measured physical zero is retained as a zero term and is not reported as missing.

## Integrated energy budget

The **Integrated energy budget** card is the joule counterpart to the instantaneous heat budget. It keeps the legacy watt evidence unchanged and adds a distinct integrated result.

- Every counted boundary and volumetric-source power history is integrated over the same positive interval with the composite trapezoidal rule. Endpoints are exact common temperature writes; interior samples come from attempt-owned solver histories. No sample is interpolated across an uncovered interval, and no adaptive extrapolation is used.
- Boundary heat and source power are positive into the region. The residual is `Σ(E_boundary + E_source) − (U_end − U_start)` in joules; storage is reported as `ΔU` and its release as `−ΔU`.
- A region budget includes its own interface side. A whole-case budget excludes the internal transfer only after both paired sides agree within the interface tolerance; an inconsistent pair leaves the residual incomplete.
- Every term reports its state, signed value in `J`, method, sample count, largest spacing, covered fraction, and source. The card reports the cadence limit and its recorded basis, the total sample count, the largest spacing, interval coverage, and every named gap.
- The evaluator rejects missing endpoint samples, conflicting duplicate timestamps, non-finite values, unknown power units, terms from a region outside the case, and incomplete regional inventory coverage. A structural zero from an adiabatic wall or an absent source needs its recorded basis; a bare zero is not accepted as complete coverage.

Three outcomes stay separate:

| Status                     | Meaning                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------- |
| Incomplete coverage        | A counted term, endpoint, cadence, inventory, or interface check is missing or contradictory.        |
| Outside tolerance          | Coverage is complete and the integrated residual exceeds its joule tolerance.                        |
| Analytic-reference failure | The independent slab evaluator's measured profile, end rates, or stored energy is outside its bound. |

A complete balance is not a solver-convergence or mesh-convergence claim. The integrated panel selects the start and end writes, a maximum integration step in seconds, and its written basis; changing the interval clears the previous result and requires a fresh evaluation. With NukeAI, select a term or coverage gap and choose **Explain with AI**; **Open evidence** rechecks the attempt revision and audited writes before focusing that exact row.

### Transient slab reference

The independent reference is a constant-property solid slab. The transverse faces are adiabatic, both ends are fixed at `T0`, and the initial profile is `T0 + A0 sin(π x/L)`. The frozen inputs are `L = 0.02 m`, `A = 0.01 m²`, `T0 = 300 K`, `A0 = 40 K`, `k = 2 W/(m·K)`, `rho = 1000 kg/m³`, and `Cp = 1000 J/(kg·K)`.

```text
alpha = k / (rho Cp) = 2e-6 m²/s
lambda = alpha (pi/L)² = 0.04934802 s⁻¹
T(x,t) = T0 + A0 sin(pi x/L) exp(-lambda t)
U_excess(t) = rho Cp A (2 L A0/pi) exp(-lambda t)
Q_each_end_into_slab(t) = -k A A0 (pi/L) exp(-lambda t)
exact 10–40 s excess-energy change = -2401.77232 J
composite-trapezoid analytic wall-rate sum at 0.5 s cadence = -2401.89417 J
```

The real qualification uses ESI OpenFOAM `v2606` `chtMultiRegionFoam` with one solid region, 20 through-thickness cells, `deltaT = 0.015625 s`, `writeInterval = 0.5 s`, fixed `300 K` ends, `zeroGradient` sides, and per-cell analytic sine averages as the initial field. In the 10–40 s window:

| Quantity                            | Value                                       |
| ----------------------------------- | ------------------------------------------- |
| Measured boundary energy            | `-2403.14789 J`                             |
| Measured stored-energy change       | `-2402.10211 J`                             |
| Integrated residual                 | `-1.04578 J` inside a `12.0105 J` tolerance |
| Largest cell-average absolute error | `0.03576 K` inside `0.05 K`                 |
| Samples per end                     | `61` at a `0.5 s` largest spacing           |

A 40-cell, `0.0078125 s` refinement measured a `-0.58438 J` residual and a `0.01039 K` maximum cell-average error. The committed evidence is `extensions/openfoam-studio/tests/fixtures/thermal-conduction/transient-slab-v2606.json`; the opt-in real-solver test is:

```bash
NUKE_E2E_OPENFOAM_THERMAL=1 \
PYTHONPATH=extensions/openfoam-studio/python \
python -m pytest extensions/openfoam-studio/tests/python/test_openfoam_thermal_benchmark.py -q
```

The synthetic integration fixture and analytic evaluator tests exercise nonuniform spacing, identical restarts, conflicting timestamps, missing endpoints, long gaps, wrong units, incomplete regional inventories, interface cancellation, and a complete-but-failed residual. Synthetic evidence never satisfies the real-solver qualification.

## Engineering reports

**Export engineering report** includes the thermal benchmark and heat budget sections when they are attached to the selected attempt. The HTML and JSON retain the reference definition, equations, provenance, evaluated criterion, rows, checks, term sources, totals, and named gaps. Re-exporting replaces the pair atomically.

## Scope and limits

- The thermal benchmark supports the committed two-layer solid fixture only. A different geometry, a fluid layer, radiation, contact resistance, temperature-dependent conductivity, or a coarser interface mesh is reported as unavailable rather than silently rescaled.
- The sensible-heat budget includes advective transport at open patches and conduction at reported walls and interfaces. Older fluid–solid attempts may lack exterior wall and open-patch reports. Their available terms remain visible with named gaps.
- A time-window balance compares instantaneous boundary rates with a finite-difference storage rate. The integrated energy budget is the time-resolved path for a strongly transient case; moving meshes, temperature-dependent material laws, and radiation need their own verification.
- These checks are independent evidence. They do not replace mesh convergence, solver convergence, or a configured-service qualification run.
