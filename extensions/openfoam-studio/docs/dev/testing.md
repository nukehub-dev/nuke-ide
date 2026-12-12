# Testing

OpenFOAM Studio has a minimal-profile suite that never imports foamForNuclear, a TypeScript suite for the schema, backend normalizers, and dashboard model, a Playwright smoke spec that runs without the toolchain, and gated full-profile end-to-end tests.

## Local checks

Run from the repository root:

```bash
python3 -m pytest extensions/openfoam-studio/tests/python -q
npx tsc -p extensions/openfoam-studio/tsconfig.json --pretty false
npx vitest run extensions/openfoam-studio/src/common extensions/openfoam-studio/src/node extensions/openfoam-studio/src/browser
npx prettier --check extensions/openfoam-studio
python3 -m ruff check extensions/openfoam-studio/python extensions/openfoam-studio/tests/python
python3 -m ruff format --check extensions/openfoam-studio/python extensions/openfoam-studio/tests/python
```

`tsc` compiles the shared protocol, state schema, Node service, browser dashboard, and tests under `src/`. The package frontend entry points at the dashboard module and the backend entry at the Node module.

## What the minimal suite covers

- Import safety without foamForNuclear (no upstream import at module load).
- Forced FFN absence returns `openfoam.missing-ffn` with install guidance.
- Request validation for missing template, project name, output directory, project file, and case directory.
- Guided defaults and state validation.
- Solver and template catalogs.
- TypeScript default state, JSON round-trip, group-vector mismatches, invalid mesh/run values, duplicate patches, and unknown solver/template.
- Backend argument building, result normalization, and missing script/interpreter errors.
- Dashboard form defaults, guided and descriptor template requests, build/run/summarize gates, and display formatters.
- Project form mapping, template parameter defaults/validation, path-derived project names, and
  `metadata.templateParameters` persistence.
- Dashboard reference cards (`partitionTemplates` separates the three buildable templates from the
  six non-buildable references), nuclear-data summary formatting, the four run-readiness items,
  and the guided target project path (`targetProjectFile`).
- State manager open/save/reopen, dirty transitions, invalid files, and recent-project capping.
- Run-stream reduction, bounded log lines, cancellation status, and frontend RPC pass-throughs.
- OpenMC handoff payload parsing, `.nuke-openmc` target rejection, and domain auto-detect row mapping.
- Sweep model (`openfoam-sweep-model.ts`): template-specific choices, comma-separated value parsing, and bounds
  (five values, finite, positive, fuel fraction 0-1, unique), `<base>-sweep-<n>` project names,
  per-variant `FfnBuildParameters`, request building, status labels/tones, and comparison deltas
  against the first successful row, including failed and running rows.
- OpenMC handoff form defaults (Fuel/Cladding/Water domains and fuel/cladding/water zones), energy-edge and delayed-group parsing,
  zone/domain uniqueness and fuel-fraction rules, scan order, state name, request building,
  preview/apply gating, range formatting, and the patched `<stem>.openmc.nuke-openfoam` name.
- Remote download batch sequencing (`openfoam-remote-batch.ts`): request deduplication and ascending
  exact-time order, local-inventory skips, failure continuation, stop-after-current, stale-batch aborts,
  and unavailable or missing inventory results. The orchestrator injects inventory, fetch, activity, and
  stop fakes, so it needs no SSH fixture or browser; live SSH/Slurm qualification remains in the gated
  remote tests below.
- Run Review (`openfoam-run-review-model.ts`, `openfoam-log-evidence.ts`): staged finding order, closed
  locations, one next action, unsaved/built/stale/unchecked states, fixed and adaptive write estimates,
  revision supersede behavior, and independent completion/convergence/conservation/field assessments.
  Small log fixtures cover FOAM fatal blocks, undefined dictionary keys, missing files and boundary
  fields, checkMesh failure, wrapped lines, CRLF, and truncated logs. The evidence store tests atomic
  writes, version and size validation, attempt containment, corrupt/absent files, and path escapes.
- Mesh inspection (`openfoam-mesh-inspection.ts`, the dock model, and `openfoam_mesh_inspection.py`):
  schema normalization for regional artifacts and checker sets, older single-artifact records, region
  switching, checker-set selection, region fingerprints, and the Run Review handoff revalidation.
  Python tests cover exact checker masks under an intentionally permuted VTK cell order, duplicate,
  out-of-range and partial labels, stale masks, face/point set rejection, per-region artifact and log
  evidence, partly failed builds, v2606 `checkMesh_<region>.json`, and sidecar verification for the
  solid artifact.
- Benchmark, GCI, and reports (`openfoam-benchmark-model.ts`, `openfoam-mesh-convergence.ts`,
  `openfoam-engineering-report.ts`, `openfoam-report-writer.ts`): analytic profile rows at several
  positions, containing-cell station mapping at faces and walls, a reviewed real-run 24 s measurement,
  units, steady window, missing fields, incompatible geometry, exact and flat data, known second-order
  convergence, unequal ratios, duplicate resolutions, near-zero normalization, asymptotic-range
  checks, and deterministic JSON. Report tests cover offline HTML, escaping, instruction-like titles,
  named gaps, relative paths, and atomic attempt/sweep writes. `openfoam-benchmark-preset.test.ts`
  checks the benchmark channel preset against the committed definition, its fixed-step Courant bound,
  build validation, heated-input clearing, and copy independence.
- Transient energy (`openfoam-thermal-integration.ts`, `openfoam-transient-slab.ts`,
  `openfoam-thermal-energy-budget-model.ts`): signed nonuniform trapezoidal integration, identical
  restarts, conflicting duplicates, missing endpoints, long gaps, wrong units, foreign regions,
  declared zeros, hour-to-second endpoints, incomplete regional inventories, paired-interface
  cancellation and failure, a complete-but-outside-tolerance residual, and the frozen slab decay,
  energy change, and quadrature targets. The committed synthetic fixture and the OpenFOAM v2606
  evidence are evaluated against the same pure modules; the panel model covers write/cadence gates,
  units, coverage labels, gaps, interface rows, and exact link targets.
- Run history and outline (`openfoam-run-history-model.ts`, `openfoam-run-history-store.ts`,
  `openfoam-results-outline-model.ts`): multiple equations and correctors, interrupted and truncated
  writes, lost cursors and resumed streams, growing logs, incompatible units across attempts, bounded
  pages, downsampling that preserves spikes, exact-write aliases, missing local writes, project and
  revision isolation, and outline selection/visibility/keyboard navigation. Fixtures are generated
  in temporary directories; no solver is required.
- Runtime provenance (`openfoam-runtime-provenance.ts`, `openfoam-run-store.test.ts`,
  `openfoam-backend-service.test.ts`): version-1 parse/round-trip, absent, invalid, and partial records,
  freeze-once semantics across project changes, explicit unavailable observations, late remote
  observation precedence, changed-runtime comparison, and portable redaction. The backend fixtures run
  a local bridge observation and a failed pinned source script with usable ambient OpenFOAM. The Python
  suite records custom-run bridge observations and a fake SSH transport worker observation. Live SSH
  and Slurm remain unqualified.
- Engineering evidence (`openfoam-engineering-evidence.ts`, `openfoam-engineering-evidence-actions-model.ts`):
  verified mesh set and aggregate/log-only capture, thermal gap versus measured zero versus a failed residual,
  expired, forged, project-switched, and stale-fingerprint or revision ids, missing audited writes, prompt-like
  labels and finding text, provider-payload redaction of operator paths and credentials, the deterministic
  prompt adapter, and the contextual action's absence without NukeAI.

The suite never claims a real solver run without the gated full profile; scripted bridge fixtures exercise transport, event handling, and record merging only.

## Playwright smoke

The dashboard smoke runs without foamForNuclear or OpenFOAM:

```bash
yarn build:browser
npx playwright test tests/ui/openfoam-studio.spec.ts tests/ui/a11y-openfoam.spec.ts
```

It opens **OpenFOAM Studio** from the Command Palette and checks the landing page's six-card
reference disclosure, the header's New Project picker, the Case guide and inline environment
checklist, the guided and descriptor-driven forms, and the `.nuke-openfoam` open handler. It also
checks Materials, the handoff dialog, Run readiness, the Results empty state, and a three-value
sweep plan. With a missing toolchain the environment rows render `openfoam.missing-*` or
`openfoam.mismatch-*` findings and the run path stays disabled. A ready toolchain renders live
values. The spec fails on browser console errors and uncaught page errors.

The OpenMC handoff check opens **Materials & Nuclear Data → From OpenMC…**, verifies the default
`Fuel`/`fuel`, `Cladding`/`cladding`, and `Water`/`water` rows, adds/removes a row, runs
**Auto-detect domains**, and confirms **Apply** stays disabled before a preview. It points the
dialog at a committed statepoint and model directory, then previews; without foamForNuclear or
OpenMC the dialog must render structured `openfoam.*` findings and keep Apply disabled, and with
the toolchain a successful preview opens Apply. The preview never runs the solver.

The accessibility audit (`tests/ui/a11y-openfoam.spec.ts`) scans the expanded landing reference
library, every tab, and the handoff dialog in light and dark themes with axe. It verifies the tab
pattern and keyboard journey and checks the 800 px layout. Serious and critical violations fail.

Backend sweep tests exercise concurrent starts, cancellation, retries, reopening a moved project,
and relative comparison exports. With `NUKE_E2E_OPENFOAM_SAVED_RUNS=1`, Playwright also builds FFTF,
saves a sweep, reloads the IDE, runs the sweep, exports JSON, and opens an attempt in Results.

Saved-field tests cover gzip headers, shared MPI writes, invalid selections, cached mesh changes,
and converter failures. The gated Python cases export real FFTF and OFFBEAT fields and check their
cell arrays and components. `NUKE_E2E_OPENFOAM_SAVED_RUNS=1` also exercises the Results selectors on
an earlier FFTF attempt, compares it to another saved result, then opens a vector field after a missing scalar file. Model metric tests cover face-area weighting, time-scoped wedge power, fuel-zone restriction, and displacement magnitude.

Run playback tests cover exact written-time names, field compatibility, bounded cache eviction, and attempt-owned exports. With `NUKE_E2E_OPENFOAM_CHT=1`, the Python tests compare regional temperatures from serial, local MPI, and reconstructed single-write case layouts. The browser test opens the authored fluid–solid run, changes the visible regions and field, and verifies that stepping preserves the clip plane and fixed range.

The gated CHT browser test also compares two runs with different meshes and write schedules. It checks the latest common write, a step without a matching write, **Match written time**, and shared range removal for incompatible quantities. Python checks verify that the same ordered mesh keeps its identity when values change, that selecting other regions changes the identity, and that small differences survive the native field read and export. It also runs two block refinements, saves interface heat at an exact write, and checks the chart, finest-variant reference, and the exported report.

With `NUKE_E2E_OPENFOAM_CUSTOM=1`, the Python sampler recovers a known uniform pressure from a real channel, checks the cut geometry and surface histories, and verifies CSV provenance and missing-write gaps. The CHT tests sample both sides near the interface from a reconstructed single-write download. The custom Chromium test reopens a saved definition, compares it across two runs, checks mesh placement and a plane offset, exercises plane and patch history controls, and compares matching vector components.

Set `NUKE_E2E_OPENFOAM_MESH=1` for the docked inspection test. It builds a real 1,280-cell channel, opens the inspector, selects a histogram bucket and typed range, reuses one native `mesh.vtk` viewer, switches metric without resetting the camera, and verifies focus returns to the Case action. A second case builds the fluid–solid channel, switches from Fluid to Solid in the same viewer, and checks the regional counts. The Python tests cover exact histogram counts, finite/non-finite splits, named Gmsh sets, retained failed checks, verified checker masks under permuted VTK order, both regional artifacts, and stale/region evidence.

Set `NUKE_E2E_OPENFOAM_THERMAL=1` for the dedicated two-layer conduction journey. It selects the thermal preset, builds and runs serial `chtMultiRegionFoam`, evaluates the analytic profile, and checks the typed heat budget. The Python test builds and solves the same fixture directly and asserts the reviewed interface temperature, flux, rate, storage window, and negative cases; it skips when the solver is unavailable. The same gate builds and runs the single-solid transient slab, then checks the frozen 10–40 s joule residual, the `0.05 K` cell-average bound, the negative end-rate sign, the `0.5 s` cadence and endpoint coverage, and the generic `measureHeatBudget` `includeHeatSeries` path. The committed v2606 evidence is `tests/fixtures/thermal-conduction/transient-slab-v2606.json`; the synthetic fixture never satisfies this gate.

`tests/ui/openfoam-editable-copy.spec.ts` needs no OpenFOAM runtime. It saves an external reference, previews a managed copy, applies one `controlDict` `endTime` change through the panel, restores it, and hashes the source before and after. The Node tests add multi-entry preview/apply/restore, staged-copy cleanup, overlap/symlink rejection, duplicate/include/binary blocks, stale apply, and two approved writes.

Readiness tests cover a mesher-only toolchain, parallel launcher requirements, a field-only interpreter, and the local SSH fixture. The fixture runs **Test connection** against its fake SSH transport and checks that no job or remote case is created. It also verifies an empty inventory on a fresh attempt and checks three exact writes around a partial local checkpoint. Set `NUKE_E2E_OPENFOAM_SSH_FIXTURE=1` for the browser test only when the IDE backend's PATH contains a local SSH test double for `openfoam-test-cluster`.

Toolchain tests use isolated `NUKE_OPENFOAM_TOOLCHAIN_ROOT` directories. They cover manifest atomicity, bounded discovery, current-pointer integrity, retired ids, validation during removal, pin resolution, and health mapping. The generic nuke-core registry tests cover absent and malformed providers, contribution isolation, and terminal provider resolution. `tests/ui/openfoam-toolchain.spec.ts` is opt-in via `NUKE_E2E_OPENFOAM_TOOLCHAIN=1` plus a disposable `NUKE_OPENFOAM_TOOLCHAIN_ROOT`. It registers and validates a ready v2606 tree, then saves a new project's first pin without starting a solver.

With `NUKE_E2E_OPENFOAM_CUSTOM=1`, Chromium converts a small named Gmsh channel, picks a face, assigns roles, and checks the effect of replacing one physical group. The CHT smoke checks that both generated interface sides are selectable and that the form reports their pairing. The Python tests read back the polygon tags, coordinate scaling, and matching CHT face counts.

With `NUKE_E2E_OPENFOAM_CAD=1`, the CAD and Studio suites share a two-volume CAD fixture. The Python test exports it through CAD, checks the group inventory and interface, rejects a wrong interface, mismatched CAD units, and quadratic tetrahedra, then solves and checks the 0.1 s interface heat against the v2606 reference. The Chromium test opens the CAD handoff, saves and reopens the Studio draft, and continues the saved attempt after the original mesh file changes.

Artifact opening needs a real run: with artifacts present, Run and Results render each row as
`.openfoam-artifact-button` with `aria-label="Open <absolute path>"` and open through
`OpenerService`.

## Full-profile e2e

Set both gates to run the full set of build and run checks:

```bash
NUKE_E2E_FFN=1 \
NUKE_TEST_PYTHON=$HOME/.conda/envs/nuke/bin/python \
python3 -m pytest extensions/openfoam-studio/tests/python tests/e2e/test_ffn_guided_e2e.py -q
```

- `test_build_guided_case_full_profile` requires `NUKE_E2E_FFN=1` and an importable foamForNuclear. It builds into `tmp_path`, then checks the `.nuke-openfoam` payload, `system/controlDict`, `system/neutroRegion/blockMeshDict`, and the `0/` field directory.
- `test_run_guided_case_full_profile` additionally requires `NUKE_TEST_PYTHON` and a ready environment (foamForNuclear, ESI OpenFOAM `v2606`, `GeN-Foam`). It builds, runs GeN-Foam, asserts a finite k-eff and a non-empty log, checks that post-preprocessing `constant/neutroRegion/polyMesh` (or `constant/polyMesh` for a regionless case) exists, then summarizes the same case.
- `tests/e2e/test_ffn_guided_e2e.py` drives the guided case through `build_case`, `run_case`, and `summarize_results` with the same gates and a ready-environment check. It asserts a finite k-eff, the log tail, artifacts, the post-preprocessing polyMesh, k-eff agreement between the run and the summary, and that the `.nuke-openfoam` state carries structured fields only (no raw OpenFOAM dictionary text).
- `test_run_reactor_and_fuel_templates` requires `NUKE_E2E_FFN=1` and a ready toolchain. It runs the default FFTF case, a two-step FFTF transient, and the one-hour PWR case. It checks written fields and summary agreement, positive transferred pin power in the transient, and reported fission gas release for PWR. These are regression cases for the reduced models.

The selected interpreter must have foamForNuclear installed. Source the OpenFOAM runtime before pytest starts. The reactor and fuel run tests fail with the probe findings if enabled without the selected solver.

## Docs screenshot

The OpenFOAM screenshots in `docs/screenshots.json` use a ready toolchain. Select an FFN Python environment and source OpenFOAM through the workspace preference or the process environment before capturing:

```bash
NUKE_DOCS_SCREENSHOTS_FILTER='OpenFOAM Studio dashboard' yarn docs:screenshots --skip-build
NUKE_DOCS_SCREENSHOTS_FILTER='OpenFOAM Studio saved run fields' yarn docs:screenshots --skip-build
yarn docs:screenshots:check
```

The capture verifies **Ready** and frames each panel around its documented content. The Results image summarizes the committed slab fixture.

With the same configured runtime, `NUKE_E2E_OPENFOAM_SAVED_RUNS=1 npx playwright test tests/ui/openfoam-studio.spec.ts -g 'opens an earlier FFTF vector field after a reload and a missing-field error'` runs FFTF twice, checks case isolation (the first attempt's log is unchanged and both attempts are retained), reloads the IDE, and opens the saved velocity field in the native viewer.

## Failure triage

- `openfoam.missing-ffn` — the interpreter does not import foamForNuclear; install the pinned source build.
- `openfoam.mismatch-openfoam` — `WM_PROJECT_VERSION` is not `v2606`; source the supported ESI environment.
- `openfoam.missing-solver` — `GeN-Foam` is not on `PATH`.
- `openfoam.missing-offbeat` — `offbeat` is not on `PATH`.
- `openfoam.missing-keff` — the run completed without a k-eff write; inspect `log.GeN-Foam` and the `uniform/reactorState` files.

See [Python Backends](python-backends.md) for the operation contracts and [Architecture](architecture.md) for the process model.

## Custom-case verification

Run the Python tests with `NUKE_E2E_OPENFOAM_CUSTOM=1` under the configured OpenFOAM runtime. They verify a real authored channel with analytical outlet flow, a named Gmsh 4.1 mesh round trip with millimetre scale, and read-only registration and FESTIM preparation using the small CFD channel fixture. Set the same gate for the optional Chromium custom run and external-to-FESTIM smoke.

The benchmark channel preset has a focused real-run browser check. Build the browser bundle first (`yarn build:browser`), install Chromium once (`npx playwright install chromium`), source the supported ESI OpenFOAM runtime, and run:

```bash
NUKE_E2E_OPENFOAM_CUSTOM=1 npx playwright test tests/ui/openfoam-studio.spec.ts -g "benchmark channel preset"
```

The test opens a blank project, applies **Use benchmark channel**, saves, builds, and runs the serial 24 s case. It opens Results and evaluates the saved attempt, asserting the 9 containing-cell velocity rows, the `4.0005e-8 m³/s` section flow, the `0.00302823 m/s²` kinematic pressure gradient, the 12 s/24 s writes, and a **Passed** verdict. The 24 s run takes about 10 seconds; the whole test takes about one minute on a warmed bundle. It needs the configured Python environment with PyVista, not foamForNuclear.

## Heated custom cases

Set `NUKE_E2E_OPENFOAM_HEATED=1` with ESI OpenFOAM sourced and `buoyantPimpleFoam` available. The custom Python suite checks spatial power transfer, mass and sensible heat closure, FESTIM snapshot eligibility and continuation on a 160-cell channel. The overlap unit test runs with NumPy alone. The TypeScript tests check run isolation, restart provenance and interpreter selection.

The same gate enables the Playwright test **continues a heated OpenFOAM run after showing the mass and heat balance**. Set `NUKE_E2E_OPENFOAM_BASHRC` to exercise the per-project source script picker. Set `NUKE_E2E_OPENFOAM_HEATING_STATEPOINT` to exercise OpenMC preview and apply with a fixed-source `heating` tally at ID 15 covering `[0, 20] × [0, 5] × [0, 5]` cm.

The heated workflow browser test also checks the mesh-quality export and runs three mesh refinements with a common recorded time. For local MPI smoke runs, use a sourced runtime with `decomposePar`, `mpirun`, and `reconstructPar`. The tetrahedral overlap regression checks mapped and unmapped power against a known clipped volume.

## Conjugate heat and remote jobs

Set `NUKE_E2E_OPENFOAM_CHT=1` with `chtMultiRegionFoam`, `splitMeshRegions`, and MPI on the sourced path. The authored-channel integration test checks both region meshes and temperatures, compares the signed interface reports, and continues from an exact write for one and two processes. The same gate enables the Chromium fluid–solid workflow.

`test_openfoam_remote.py` replaces the SSH executable with a local transport fixture. Its scheduler fixtures cover queue, accounting and cancellation states. The tests cover selective downloads, recovering a cancelled write, incomplete field detection and rejection of unsafe archive paths. The same fixture asserts the worker's bounded `WM_PROJECT_VERSION`/distribution observation, its absence before launch, and that no host or operator path enters it. For deployment smoke testing, use a configured host and Slurm partition with the same OpenFOAM build as the IDE.

The real heated browser test can gate solver execution through a temporary wrapper and reload the workbench while it is running. Set `NUKE_E2E_OPENFOAM_HEATED=1`, `NUKE_E2E_OPENFOAM_REATTACH=1`, and `NUKE_E2E_OPENFOAM_BASHRC` to a usable source script. The test checks reconnection and then continues from the latest complete write. The fluid–solid browser test covers saving and reopening a comparison, exact-time measurement tolerances, report export, and inspection of a measured variant in Visualizer.
