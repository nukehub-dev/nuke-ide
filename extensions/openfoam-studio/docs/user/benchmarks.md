# Benchmarks, Mesh Convergence, and Reports

OpenFOAM Studio checks a saved result against an independent reference, estimates mesh convergence for a spatial study, and exports portable evidence. The benchmark reads the selected attempt’s frozen geometry, patch roles, viscosity, and inlet velocity. Editing the case leaves that evidence intact.

## Benchmarks

A **benchmark** is a versioned definition of one independent comparison. It records:

- the evidence class: analytic solution, conservation check, reference data, or regression contract;
- the supported case shape, geometry, patches, viscosity, inlet, and pressure convention;
- the reference method, equation, provenance, assumptions, and limitations;
- the evaluated quantity, unit, steady window, sampling semantics, and acceptance tolerances.

The bundled **Laminar plane Poiseuille channel** benchmark is an analytic reference. It supports the generated `icoFoam` rectangular block channel:

| Item              | Value                                                             |
| ----------------- | ----------------------------------------------------------------- |
| Duct              | `0.1 m × 0.002 m × 0.02 m` (length × wall-normal height × width)  |
| Cells             | `20 × 20 × 4`                                                     |
| First cell centre | `5e-5 m` from each wall (`H / (2 Ny)`); full cell height `1e-4 m` |
| Walls             | No-slip on the wall-normal and spanwise faces                     |
| Inlet             | Uniform `0.001 m/s` along +x                                      |
| Viscosity         | Kinematic `ν = 1e-6 m²/s`                                         |
| Outlet pressure   | Fixed kinematic pressure `0 m²/s²`                                |
| Steady window     | `12–24 s`                                                         |
| Developed section | At or after `0.05 m`                                              |
| Reference         | `u(y) = G/(2ν) · y · (H − y)`, `G = 12νU/H²`, `Q = UHW`           |

`icoFoam` solves for **kinematic pressure** `p/ρ` with dimensions `m²/s²`. The benchmark's driving gradient `G` is therefore kinematic, in `m/s²`, not dynamic `Pa/m`. Convert a dynamic pressure difference by dividing by density before comparison.

### Benchmark channel preset

**Case → Use benchmark channel** fills the editable draft with the reviewed benchmark case. This is the benchmark case, not a general channel default: do not use it as a starting point for an unrelated model.

| Setting          | Value                                                |
| ---------------- | ---------------------------------------------------- |
| Solver           | `icoFoam`                                            |
| Block            | `0.1 m × 0.002 m × 0.02 m` (length × height × width) |
| Cells            | `20 × 20 × 4`                                        |
| Patches          | `inlet`, `outlet`, `wall`                            |
| Viscosity        | Kinematic `ν = 1e-6 m²/s`                            |
| Initial velocity | `(0, 0, 0) m/s`                                      |
| Inlet velocity   | `(0.001, 0, 0) m/s`                                  |
| Outlet pressure  | `0 m²/s²`                                            |
| End time         | `24 s`                                               |
| Time step        | Fixed `0.005 s`                                      |
| Write interval   | `12 s` (writes at 12 s and 24 s)                     |
| Processes        | `1`                                                  |

The preset only changes the draft through the normal editor update. It does not save the project, build the case, or start the solver. Review the values, save the draft, build, and run. A serial run of the 24 s case takes about 10 seconds on the reference workstation. The measured maximum Courant number is `0.0029`, so the fixed step is stable and far below the `icoFoam` limit.

Open **Results → Benchmark → Evaluate saved attempt** after the run. The card reads the latest written time with `U`, compares the 9 station values from the mid-channel line profile, the outlet section flow, and the kinematic inlet-to-outlet pressure gradient. A reviewed run writes `24` and evaluates as **Passed** with these values:

| Quantity                  | Reference    | Measured         |
| ------------------------- | ------------ | ---------------- |
| Section flow              | `4e-8 m³/s`  | `4.0005e-8 m³/s` |
| Driving pressure gradient | `0.003 m/s²` | `0.00303 m/s²`   |

The velocity tolerance is `3%` relative or `1e-5 m/s` absolute. This bound was measured, not guessed: on the 20-cell through-thickness mesh the containing-cell stations read up to `2.5%` above the analytic cell average, and the wall-adjacent cell reads `7.9e-6 m/s` above its analytic average. Section flow and pressure gradient keep the tighter `2%` relative bound because the reviewed run measured `0.01%` and `0.9%` error. Re-measure before tightening either bound for a different mesh or solver version.

### Evaluate a saved attempt

Open the benchmark card in **Results** for a saved custom case, choose the definition, and select **Evaluate saved attempt**. The evaluator reads the active attempt at one exact written time and compares:

- the axial-velocity profile across the channel height;
- the section volumetric flow;
- the driving pressure gradient.

The card shows the reference and measured values, absolute and relative error, and a result per row. It also lists every check, including why a comparison is unavailable. The evaluator never throws for a stale or incompatible measurement: a write outside the steady window, a changed geometry, a wrong unit, a mismatched sampling definition, or a stopped run with missing fields returns an **unavailable** result with the reason.

### Pass, fail, and unavailable

| Verdict     | Meaning                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------ |
| Passed      | Every required quantity is present and within its absolute or relative tolerance.                                  |
| Failed      | A present comparison is outside tolerance.                                                                         |
| Unavailable | A required quantity or precondition is missing or incompatible. The rows and checks still show what was available. |

A row passes when the absolute error is within the absolute tolerance **or** the relative error is within the relative tolerance. A relative error is undefined for an exact zero reference, so such a row relies on the absolute bound.

### Sampling

- **Sample position** is the containing-cell station sample produced by the Results line-profile tool. Each position is a station coordinate and the value is the finite-volume cell value of the cell that contains it. A station exactly on a cell face resolves to the low-coordinate cell, and the analytic reference is averaged over that cell's thickness.
- **Cell average** treats each position as a cell centre and averages the analytic profile over the supplied through-thickness cell height. Use it for an explicitly cell-centred profile. Without a cell height the comparison is unavailable.

A containing-cell station at a no-slip wall therefore compares the wall-adjacent cell value with the analytic average over that cell, not with zero at the wall point. This is the only finite-volume value the line sampler can report at the boundary. Results uses the through-thickness cell count recorded in the saved block inputs. It checks the saved velocity and kinematic pressure units and uses volumetric flow.

The same face rule applies in the streamwise direction. The card's line at `x = 0.05 m` lies on a cell face for the 20-cell streamwise mesh, so the sampler reports the upstream cell centre at `x = 0.0475 m`. That is still far beyond the sub-millimetre entrance region at this Reynolds number, and the evaluator checks the requested section against the documented developed region.

The evaluated section must be in the developed region. A profile taken near the inlet, a channel whose width is less than ten times its height, or a write before the steady window is reported as unavailable rather than silently compared.

The bundled fixture values are analytic. They test the evaluator and never claim that an OpenFOAM run succeeded.

## Mesh convergence (GCI)

The optional **Mesh convergence (GCI)** panel appears in the Sweeps verification view. Save the exact write and primary scalar measurement before analyzing. Studio reads the realized cell counts from each attempt’s retained `checkMesh` logs and verifies the time step and solver settings against the frozen inputs. A vector probe needs a scalar field for GCI; its full vector remains available in sweep verification. It analyzes three realized refinements of the same mesh family at one common exact write. The existing absolute-tolerance verification remains available for all sweeps, including two-variant and time-step studies.

### Eligibility

The analysis requires:

- the `Mesh refinement factor` sweep parameter;
- three distinct successful variants from distinct attempts;
- one exact common written time;
- the same measured quantity, unit, region, sampling definition, and solver settings;
- realized mesh sizes or cell counts from the checked meshes;
- a uniform refinement family;
- a fixed time step, or a recorded justification for a varying step.

A two-dimensional, strongly anisotropic, or independently refined regional mesh needs a separate size definition and is reported unavailable. Integer rounding that makes two variants resolve to the same grid size is also reported as a duplicate resolution instead of producing a false order.

### Method

The three levels are ordered by realized grid size: fine (`h1`), medium (`h2`), and coarse (`h3`). With the measured scalar `φ`:

```text
ε21 = φ2 − φ1          ε32 = φ3 − φ2
r21 = h2 / h1          r32 = h3 / h2
```

The observed order `p` solves the Richardson relation by fixed-point iteration:

```text
s  = sign(ε32 / ε21)
p  = (1 / ln r21) · | ln |ε32 / ε21| + ln((r21^p − s) / (r32^p − s)) |
```

The reported estimates are:

```text
φ_ext    = (r21^p · φ1 − φ2) / (r21^p − 1)
GCI_fine = Fs · |(φ2 − φ1) / φ1| / (r21^p − 1)
```

`Fs = 1.25` is the standard safety factor. The fine-grid GCI is shown as a percentage of the fine value, not as an absolute value. The asymptotic-range check compares the paired estimates:

```text
GCI_fine · r21^p / GCI_medium ≈ 1
GCI_medium = Fs · |(φ3 − φ2) / φ2| / (r32^p − 1)
```

The default allowed deviation is 10%; refinement ratios must agree within 5%. A study can be eligible while its numerical estimate is unsupported. The panel then shows one of these bounded classifications:

| Classification       | Meaning                                                                          |
| -------------------- | -------------------------------------------------------------------------------- |
| Converging           | Stable, monotone, equal-ratio refinement with a positive observed order.         |
| Oscillatory          | Successive changes alternate sign. Raw values are retained; no order is claimed. |
| Divergent            | Refining the mesh increases the change. Raw values are retained.                 |
| Unequal ratios       | `r21` and `r32` differ beyond tolerance. Raw values are retained.                |
| Duplicate resolution | Two variants resolved to the same size or cell count. Refine one variant.        |
| Unavailable          | The level set is incomplete, non-uniform, or not comparable.                     |

Exact flat data is classified as converging with zero change and an indeterminate order. Values at or too close to zero cannot support a relative GCI and are reported unavailable. Negative values are supported as signed scalars.

GCI is an uncertainty estimate, not a pass/fail criterion. A study with a large GCI can still satisfy an absolute tolerance, and a passing tolerance does not prove asymptotic convergence.

## Engineering reports

Choose **Export engineering report** in **Results** or **Export sweep engineering report** after saving the verification definition in **Sweeps**. Each export writes two files in the selected attempt or sweep directory:

- `engineering-report.html` — a self-contained document with inline styles, inline SVG charts or data-URI images, tables, and escaped text;
- `engineering-report.json` — the same checked evidence in stable, machine-readable form.

The HTML makes no network requests, loads no external fonts or scripts, and stays legible when the project, run store, and images are unavailable. Each file is replaced atomically after it is fully written. Re-export the report if the write fails.

### What the report records

- the reviewed case name, kind, solver, and regions;
- the OpenFOAM, foamForNuclear, Python, process, and platform provenance that was available;
- mesh checks and realized cell count;
- completion, convergence, conservation, and field assessments as separate rows;
- exact writes and units from the attempt’s local field inventory or the sweep’s saved measurement definition;
- reference and measurement methods with their sources;
- benchmark reference, assumptions, limitations, rows, errors, and verdict when the selected attempt has been evaluated in this session;
- the independent thermal benchmark reference, equations, tolerance, exact write, cell-centre rows, interface temperature, signed flux, heat rate, checks, and verdict when attached;
- the heat-budget scope, evaluation mode, terms, signed totals, residual criterion, inventory method, and named unavailable gaps when attached;
- mesh-convergence sizes, ratios, values, observed order, extrapolation, GCI, and the asymptotic check when the exported sweep includes the analyzed variants;
- a bounded solver log chart for attempt reports or measurement tables and an available grid study chart for sweep reports;
- relative input and log references;
- named gaps for artifacts that were expected but unavailable.

### What the report excludes

Project names, comments, and log excerpts are treated as data. The renderer escapes them as HTML text and redacts credentials, remote URLs, and absolute operator paths. Instruction-like log text is displayed as text and cannot become markup. Evidence paths must be relative to the owning attempt or sweep directory; an absolute path is removed and named as a gap.

Embedded images are limited to four images, 1,500,000 base64 characters each, and 6,000,000 characters in total. Prefer the inline SVG chart and tables; the committed fixture report with one chart and one table measures about 15 KB of HTML and 8 KB of JSON. An image over the limit is omitted and listed under **Named gaps** instead of bloating the report.

The JSON uses sorted object keys, so re-exporting the same evidence produces the same machine-readable bytes. Reopen the JSON to inspect the recorded version, title, export time, assessments, benchmark, convergence result, evidence references, and gaps without opening Studio.

The thermal benchmark and heat-budget sections are documented separately in [Thermal validation and heat budgets](thermal-validation.md).

## Scope and limits

- The channel benchmark is one analytic fixture. It does not validate a different geometry, a turbulent case, a compressible case, or a nuclear template.
- The generated channel has no-slip side walls. The plane reference does not correct side-wall or entrance effects; the definition states the width ratio and developed section required for a credible comparison.
- The comparison is containing-cell evidence. A coarse through-thickness mesh and a station on a cell face shift the wall-adjacent value by a fraction of a cell even when the flow is correct; the documented tolerance covers the reviewed 20-cell case only.
- GCI covers one uniformly refined mesh family and one scalar at one write. It does not replace a temporal-order study, a conservation check, or the absolute-tolerance verification.
- Reports freeze the evidence that was checked at export. They do not rerun the solver or refresh a missing artifact later.
