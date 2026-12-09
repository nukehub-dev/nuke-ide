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

## Engineering reports

**Export engineering report** includes the thermal benchmark and heat budget sections when they are attached to the selected attempt. The HTML and JSON retain the reference definition, equations, provenance, evaluated criterion, rows, checks, term sources, totals, and named gaps. Re-exporting replaces the pair atomically.

## Scope and limits

- The thermal benchmark supports the committed two-layer solid fixture only. A different geometry, a fluid layer, radiation, contact resistance, temperature-dependent conductivity, or a coarser interface mesh is reported as unavailable rather than silently rescaled.
- The sensible-heat budget includes advective transport at open patches and conduction at reported walls and interfaces. Older fluid–solid attempts may lack exterior wall and open-patch reports. Their available terms remain visible with named gaps.
- A time-window balance compares instantaneous boundary rates with a finite-difference storage rate. It closes for the steady fixture; a strongly transient case needs its own time-resolved interpretation.
- These checks are independent evidence. They do not replace mesh convergence, solver convergence, or a configured-service qualification run.
