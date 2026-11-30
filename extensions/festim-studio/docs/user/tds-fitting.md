# TDS Fitting

Results **Fit…** fits a curated set of numeric case parameters to a measured
thermal-desorption series. The fit re-runs the active case with a derivative-free
Nelder-Mead optimizer, compares the selected CSV export with the measurement, and
shows the measured, initial, and best curves with the objective history.

Fitting never changes the active project. **Apply best parameters to a copy**
creates a new unsaved case with the fitted values; the original project and its
file stay untouched.

## Before you fit

The Results session must hold a successful run that wrote the target CSV export,
and the export must still be listed under **Artifacts**. Profile, inventory, and
surface-flux CSVs are all valid targets; a Profile1D file is not fitted because
its first column is position, not time. Save the project before fitting: the fit
writes its artifacts beside the saved project file.

The selected Python environment needs `scipy` in addition to the normal FESTIM
stack. If scipy is missing, the dialog reports a missing-package error instead of
starting an optimizer. Install it in the selected environment with conda or pip, then reopen Results and run the fit.

## Measured CSV

The measured file is a small delimited table:

```text
t,flux
0,0
1,1.2e-8
2,3.4e-8
```

- Use a comma or semicolon delimiter. A header row is optional.
- The first numeric column is the measurement axis. In **Time** mode it is time
  in seconds; in **Temperature** mode it is temperature in kelvin.
- The second column is the measured value. An optional third column is the
  per-sample weight (finite and positive); omitted weights are 1.
- The axis must be finite and strictly increasing (no duplicate or unsorted
  samples). Non-numeric or non-finite cells are rejected with the offending row.
- A fit window (min/max) restricts the compared samples in either mode.

You can browse for the file or paste its contents into the dialog.

## Parameters and bounds

The table lists only fields the backend accepts as constants:

| Group               | Fields                      |
| ------------------- | --------------------------- |
| Materials           | `d0`, `eD`, `kS0`, `eKS`    |
| Implicit species    | `n`                         |
| Reactions           | `k0`, `eK`, `p0`, `eP`      |
| Traps               | `k0`, `eK`, `p0`, `eP`, `n` |
| Boundary conditions | numeric `value`             |
| Sources             | numeric `value`             |
| Temperature         | constant `value`            |

Callable expressions, species-dependent maps, checkpoint imports, and a
non-constant temperature are not fitted. Each selected row needs a finite
initial value and bounds with `min < max` and `min ≤ initial ≤ max`; bounds must
stay inside the physical domain (activation energies 0–5 eV, non-negative
pre-exponentials and densities, constant temperature above 0 K). The checkboxes
choose which rows move; unselected rows keep their current value.

## Time vs temperature mode

- **Time** compares the model series with the measured samples at the measured
  times by linear interpolation inside the overlapping range.
- **Temperature** samples the model's analytic `T(t)` and compares flux against
  temperature, like an experimental TDS plot. Only the increasing ramp segment
  is used, and the measured flux is interpolated onto the model temperature
  grid. The fitting workflow supports a constant or analytic
  expression/conditional/`xt` temperature that depends on `t` only. A
  temperature that depends on `x`, a checkpoint field, or the heat handoff is
  refused with an explanation.

The objective is **RMSE** by default; **MAE** is available. A measured weight
column weights the residuals.

## Optimizer and budgets

The method is fixed to `scipy.optimize.minimize(method="Nelder-Mead")`.
Parameters are optimized in normalized `[0, 1]` coordinates so a `1e-7`
diffusion pre-exponential and a `1e25` trap density share one simplex scale.
Vectors that leave the request bounds or the physical domain get a large
penalty and do not launch a solver.

- **Max evaluations** counts forward runs (2–500; default 40 in the dialog).
- **fatol** is the absolute objective tolerance. Leave it empty for
  `1e-6 × initial objective`.
- **xatol** is the normalized simplex tolerance (default `1e-3`).
- The service also enforces a wall-clock budget (default 30 minutes) and never
  runs under MPI; every evaluation is serial.

Progress reports the evaluation count, best objective, and elapsed time.
**Cancel fit** stops the job through the shared backend cancellation path and
keeps the partial history. A fit that reaches the evaluation budget still returns the best point
found so far; the status reads **Budget reached** rather than claiming
convergence.

Each fit writes `fits/<timestamp>/` beside the saved project with the best,
initial, and predicted curves, the full (or partial) history JSON, and a
portable `report.md`. The artifact directory is listed in the result.

## Reading the result

The latest result stays under **Last fit** while Results remains open, so closing
the dialog does not lose the chart or history; a new run clears it. The chart
overlays the measured samples with the prediction at the initial and best
values. The table lists each fitted parameter's current and best values,
the signed relative delta, and its bounds; the history table shows the objective
at each evaluation (newest 40 rows). Failed evaluations receive the penalty and
are reported as warnings.

A fit is not a unique material measurement. Trap density, detrapping energy,
and other parameters can trade off against each other, and Nelder-Mead can stop
in a local minimum. Check the objective history, rerun from a different initial
guess or narrower bounds, and treat the best values as a starting point rather
than uncertainty-quantified material data. The fitting workflow has no Bayesian
uncertainty, multi-objective fit, surrogate model, or automatic project
mutation.

## Apply to a copy

**Apply best parameters to a copy** deep-copies the case, writes the fitted
values into that copy, names it `<project> (fit copy)`, clears its run history,
and opens it as a new unsaved project. The file on disk is not overwritten and
nothing runs automatically. Review the values and run the copy from Results.

## Synthetic TDS example

The 1D TDS starter has two traps. A reproducible acceptance case uses the
same physics with a compact mesh and a 30 K/s ramp:

1. Run the case at a known first-trap density (`n = 1.1e-3 × W atom density`)
   and detrapping energy (`E_p = 0.84 eV`), and keep `trapped_H1.csv` (the first
   trap inventory) as the measured series over the ramp (`t ≥ 35 s`). The
   surface-flux CSV is also a valid target, but inventory is more sensitive to
   the trap density in this compact case.
2. Copy the case and set the initial guesses to `n = 1.3e-3 × W atom density`
   and `E_p = 0.87 eV`.
3. Fit `implicitSpecies.4.n` (bounds `0.5e-3` to `2.0e-3 × W atom density`) and
   `reactions.1.eP` (bounds `0.70` to `1.0 eV`) in **Time** mode with 24
   evaluations.

The full-profile end-to-end test recovers the trap density within 20% and the
detrapping energy within 0.05 eV, and it checks that the input state is
unchanged. Runtime depends on the mesh and final time; the compact case takes a
few seconds per evaluation, while the full 20 µm TDS mesh is substantially
slower, so keep the evaluation budget small until the fit looks reasonable.
