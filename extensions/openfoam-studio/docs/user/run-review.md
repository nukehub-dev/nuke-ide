# Run Review and Saved Outcomes

Run Review is a read-only check shown directly above the primary Run action in **Run**. It summarizes the case that will launch, groups existing validation, runtime, mesh, and solver findings, and proposes one next action when something blocks the run. Opening the review never saves the project, probes a runtime, submits a remote job, or starts a solver.

## What the review shows

The summary grid names the reviewed case or draft, the selected solver, the effective toolchain source (project pin, global selection, managed current, source-script preference, or inherited environment), the local or remote target, the MPI rank count, mesh readiness, the end time and time step, and the write interval. It also shows the retained build's cell count and planned write count when the available evidence supports an exact estimate.

The review state describes the inputs rather than the solver:

- **Unsaved draft** means the document has not been saved yet. The existing Run action saves it before launching.
- **Built mesh** means the retained build matches the reviewed inputs.
- **Stale build** means the case changed after the retained build. Run rebuilds the case before solving.
- **Build unchecked** means no matching build or checkMesh result is available.

Edits made after a review or environment check starts mark that result **superseded**. Check again before using its findings to launch a run. The existing Run action still performs its own current gates when it starts.

## Finding groups and locations

Findings are grouped into four stages:

| Stage   | Covers                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------- |
| Setup   | Project identity, template or solver selection, nuclear data, thermal inputs, and other case parameters |
| Runtime | Python interpreter, OpenFOAM source script, solver executables, MPI tools, and the remote connection    |
| Mesh    | Mesh source, Gmsh groups, patch roles, geometry, checkMesh quality, and named boundary definitions      |
| Solver  | Time and write controls, schemes, solver configuration, and retained solver-log failures                |

The concrete message comes first. The stable code, source, suggestion, and one bounded evidence excerpt follow. A row with a navigation target offers one action:

- A case path focuses the matching Case field.
- A named patch selects the patch row or boundary preview.
- A log line opens the owned `checkMesh` or solver log at the one-based line that reported the failure.
- A mesh-quality finding with verified checker membership opens the inspector at that build and region and selects the named checker cell set. Without verified membership the finding keeps its log link and states that cell selection is unavailable.
- An owned mesh or field artifact opens it in the existing viewer.

The primary action uses the same surfaces as the rest of Studio: **Choose Python environment**, **Review OpenFOAM source**, **Edit remote profile**, **Test connection**, **Check again**, **Open log**, or the ordinary Run action. Passing details stay collapsed; only blocked runs move their findings above the Run button.

A retained log finding opens its own file at the recorded line. A finding from the live stream offers **Show live solver log** and focuses the bounded preview.

## Estimates and their limits

The cell count comes from the retained build only when that build used the reviewed inputs. An unsaved, missing, or stale build shows a reason instead of a number.

The planned write count is exact only for a fixed time step with a fixed time-based write cadence. Studio labels the estimate unavailable when:

- adaptive time stepping is enabled;
- `writeControl` counts time steps instead of solver time;
- the end time, write interval, or time step is missing.

An unavailable estimate never hides validation findings or prevents a review. It only withholds a number the evidence cannot support.

## Saved-run outcomes

In **Results → Overview**, **Run outcomes** shows four independent assessments for the selected attempt:

- **Completion** follows the process status: succeeded, failed, cancelled, interrupted, or still running.
- **Convergence** applies the documented initial-residual criterion to the latest result residuals. While the solver is running, the check stays not evaluated.
- **Conservation** uses the signed balance already measured for a custom CHT or heated attempt. A missing term makes the result not evaluated instead of guessing; an attempt without a measured balance stays unavailable.
- **Field availability** reports a locally readable complete write. A stopped attempt with a complete write can still be inspected. A remote attempt whose write has not been downloaded is unavailable until it is downloaded in Run.

Each row carries its state badge, criterion, source, unit, evaluated window, and a plain explanation when evidence is missing. A successful process and a failed conservation check are shown separately; the process result never stands in for a numerical verdict.

### Measured conservation evidence

Results reads a balance only from an attempt that already finished successfully and has a local case directory. It never starts or continues a solver.

- A **fluid–solid** custom attempt (`chtMultiRegionFoam`) reads the `sampleInterface` history. The latest common written time is judged; the backend returns at most the 200 newest common writes. The signed imbalance is fluid interface heat plus solid interface heat, the entering power is the larger absolute side, and the criterion is `|imbalance| ≤ max(1 W, 0.5% of entering power)`. The evaluated window is that latest common write. The terms are fluid interface heat and solid interface heat.
- A **heated** custom attempt (`buoyantPimpleFoam` with thermal inputs) reads the `sampleCase` thermal balance. The latest written row is judged only when it carries a complete sensible heat residual; a later row without one leaves the result unavailable instead of falling back to an older balance. The evaluated window is the storage interval from the preceding heat row to that row. The residual is added heat plus wall heat minus net outward sensible heat minus the storage rate, and the criterion is `|residual| ≤ max(1 W, 1% of net added heat)`. Measured terms are added heating power, wall heat input when present, net outward sensible heat, and the sensible heat storage rate.

The defaults above are the documented comparison. A missing term is listed on the row and leaves the result **not evaluated**, not passed. Conservation stays **unavailable** with a reason when the attempt has no common written samples, only one sample, a relative or non-watt residual, no complete balance at the latest written heat row, no local case copy for a remote attempt, or a read failure. A running, cancelled, interrupted, or failed attempt is not read for a verdict.

## Unavailable evidence

Older attempts have no optional evidence file. Studio derives what it can from the attempt record, solver result, residuals, and owned logs. Missing evidence stays explicit:

- **Unavailable** means the attempt does not contain the data needed for the check.
- **Not evaluated** means a criterion or a complete measurement was not available, or the run is still in progress.
- **Failed** means the available evidence did not meet the stated criterion.

Deleting or moving an owned artifact makes that evidence unavailable without breaking the rest of Results. Reading a saved attempt never reruns it.
