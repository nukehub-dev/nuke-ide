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
- Dashboard form defaults, guided-case request construction, build/run/summarize gates, and display formatters.
- Dashboard reference cards (`partitionTemplates` separates the guided template from the
  eight non-buildable reactor/fuel references), nuclear-data summary formatting (state, zones,
  group counts, fuel fraction, removal/nu-fission/diffusion min/max/mean), the four
  run-readiness items, and the guided target project path (`targetProjectFile`).
- Session sweep model (`openfoam-sweep-model.ts`): comma-separated value parsing and bounds
  (five values, finite, positive, fuel fraction 0-1, unique), `<base>-sweep-<n>` project names,
  per-variant `FfnBuildParameters`, request building, status labels/tones, and comparison deltas
  against the first successful row, including failed and running rows.
- OpenMC handoff form defaults (fuel/cladding/water zones), energy-edge and delayed-group parsing,
  zone/domain uniqueness and fuel-fraction rules, scan order, state name, request building,
  preview/apply gating, range formatting, and the patched `<stem>.openmc.nuke-openfoam` name.

The suite never fakes a successful solver run. The only successful run comes from the gated full profile.

## Playwright smoke

The dashboard smoke runs without foamForNuclear or OpenFOAM:

```bash
yarn build:browser
npx playwright test tests/ui/openfoam-studio.spec.ts
```

It opens **OpenFOAM Studio** from the Command Palette, checks the Environment, Guided case, Materials & nuclear data, Run, Results, and Sweeps & comparison sections, the `slab-1d-1g` template and its parameter fields, the eight **Reactor & fuel references** cards, and the run-readiness strip, then selects **Check environment**. With a missing toolchain the section must render `openfoam.missing-*` or `openfoam.mismatch-*` findings, the status stays not ready, and **Build guided case**, **Run case**, and **Run sweep** stay disabled with a reason. A ready toolchain renders the five environment values instead. The spec fails on console severity-`error` and page errors, and never requires FFN.

The spec also opens **Materials & nuclear data → From OpenMC…**, checks the source, group, and zone fields (including the three default `fuel`/`cladding`/`water` rows and the row add/remove actions), and confirms **Apply** stays disabled before a preview. It points the dialog at a committed statepoint and model directory, then previews; without foamForNuclear or OpenMC the dialog must render structured `openfoam.*` findings and keep Apply disabled, and with the toolchain a successful preview opens Apply. The preview never runs the solver, and the dialog must not produce console errors.

The new surfaces are toolchain-free Playwright targets: the eight **Reactor & fuel references** cards (`.openfoam-reference-card`, with Reactor/Fuel and Reference only badges and no build button), the Materials & nuclear data empty state, the muted Run readiness strip (`.openfoam-readiness`, `aria-label="Run readiness"` with Environment, Project, Case directory, and Log & artifacts), and the **Sweeps & comparison** section (`.openfoam-sweep-grid`, **Sweep parameter**, **Sweep values**, **Plan sweep**, **Run sweep**). The sweep smoke fills values, plans the variants, asserts the `.openfoam-sweep-table` rows with their `<base>-sweep-N` project names and **Session comparison** heading, and keeps **Run sweep** disabled without a ready environment. The OpenMC dialog uses `.openfoam-openmc-dialog` and the five OpenMC source/group/zone/preview controls. Artifact opening needs a real run: with artifacts present, Run and Results render each row as `.openfoam-artifact-button` with `aria-label="Open <absolute path>"` and open through `OpenerService`.

## Full-profile e2e

The real build and run tests skip unless both gates are set:

```bash
NUKE_E2E_FFN=1 \
NUKE_TEST_PYTHON=$HOME/.conda/envs/nuke/bin/python \
python3 -m pytest extensions/openfoam-studio/tests/python tests/e2e/test_ffn_guided_e2e.py -q
```

- `test_build_guided_case_full_profile` requires `NUKE_E2E_FFN=1` and an importable foamForNuclear. It builds into `tmp_path`, then checks the `.nuke-openfoam` payload, `system/controlDict`, `system/neutroRegion/blockMeshDict`, and the `0/` field directory.
- `test_run_guided_case_full_profile` additionally requires `NUKE_TEST_PYTHON` and a ready environment (foamForNuclear, ESI OpenFOAM `v2606`, `GeN-Foam`). It builds, runs GeN-Foam, asserts a finite k-eff and a non-empty log, checks that post-preprocessing `constant/neutroRegion/polyMesh` (or `constant/polyMesh` for a regionless case) exists, then summarizes the same case.
- `tests/e2e/test_ffn_guided_e2e.py` drives the guided case through `build_case`, `run_case`, and `summarize_results` with the same gates and a ready-environment check. It asserts a finite k-eff, the log tail, artifacts, the post-preprocessing polyMesh, k-eff agreement between the run and the summary, and that the `.nuke-openfoam` state carries structured fields only (no raw OpenFOAM dictionary text).

All three skip cleanly without the dependencies; the run tests report the missing environment findings when the gates are set but the toolchain is not ready. The selected interpreter must have foamForNuclear installed, and the OpenFOAM/GeN-Foam environment must be sourced before pytest starts.

## Docs screenshot

The dashboard image is declared in `docs/screenshots.json` and captured by the gated docs suite:

```bash
NUKE_DOCS_SCREENSHOTS_ONLY=openfoam-dashboard yarn docs:screenshots --skip-build
yarn docs:screenshots:check
```

The capture opens the dashboard, runs **Check environment**, plans a three-value slab-height sweep, and records the environment findings, the six workbench sections, the Session comparison table, and the From OpenMC action; it does not need FFN or OpenFOAM and never starts a solver run.

## Failure triage

- `openfoam.missing-ffn` — the interpreter does not import foamForNuclear; install the pinned source build.
- `openfoam.mismatch-openfoam` — `WM_PROJECT_VERSION` is not `v2606`; source the supported ESI environment.
- `openfoam.missing-solver` — `GeN-Foam` is not on `PATH`.
- `openfoam.missing-keff` — the run completed without a k-eff write; inspect `log.GeN-Foam` and the `uniform/reactorState` files.

See [Python Backends](python-backends.md) for the operation contracts and [Architecture](architecture.md) for the process model.
