# Testing

Verification commands for `festim-studio` (run from the repo root):

```bash
npx lerna run build --scope festim-studio
npx vitest run extensions/festim-studio
yarn test:python
yarn lint
```

## What to run

- **Compile:** `npx lerna run build --scope festim-studio` runs `tsc` (`noUnusedLocals` clean) and `copy-css`.
- **Frontend tests:** `npx vitest run extensions/festim-studio` covers the schema (including the table-driven problem-family rules, run-config normalization/validation, callable tolerances, and the full adaptive stepsize rules), migration, run command (serial/parallel argv, hosts, and the shared parallel guards), Python exporter (numeric and callable tolerances, every stepsize field, merged milestones), project templates, vertex display formatting and problem-family helpers (`festim-permeation-state.test.ts`), the environment service (`festim-environment-service.test.ts`: no-environment, one-shot health probe, missing packages, selection, and check caching), the OpenMC handoff form/command mapping (`openmc-handoff-model.test.ts`, `openmc-handoff-commands.test.ts`), and the capability fake-registry tests (`festim-capabilities.test.ts`: registration, `ok: false` before a case loads, invalid-path rejection, workspace `when` gate, plus state-wired summarize/validate with enclosure/interface/manifold presence counts, SNES log triage thresholds, bounded log tails, scoped preview/apply for materials, species (with discontinuous subdomain defaults), boundary conditions, settings (including adaptive stepsize and callable tolerances), mesh, and enclosures with stale and cross-domain rejection, and unsafe-input refusal). The handoff capability pair is covered separately (`festim-openmc-handoff-capabilities.test.ts`: registration, request mapping, path/raw-input refusal, error findings, proposal storage, stale-state rejection, state adoption, and undo).
- **Catalog drift:** `npx vitest run extensions/nuke-ai/src/browser/agent/nuke-capability-catalog.test.ts` verifies every `nuke.festim.*` catalog entry (prompt line budget, tool names, diagnostics and MCP allowlists). The dashboard reads reuse the four catalogued diagnostics tools; the scoped preview/apply pairs add chat-only entries and stay out of the MCP read-only allowlist.
- **Python tests:** `yarn test:python` runs the minimal profile (`pytest` + `numpy`) including forced-absence guards. Full-dependency runs use the docker image profile (`NUKE_TEST_PYTHON`, `NUKE_E2E_FESTIM=1`); any real FESTIM run is opt-in and skips cleanly without the environment, asserting the `TotalVolume`/`AverageVolume` CSV shape plus the `Profile1DExport` series and the field-file existence/empty check. `tests/e2e/test_festim_parallel_e2e.py` compares a serial run with `mpirun -np 2` (folded CSV and export value), the interior-manifold refusal, and the `Profile1D` truncation warning; it skips when no `mpirun`/`festim` MPI fabric is available. E2E tests carry `@pytest.mark.e2e` and never rely on machine-specific paths.
- **UI checks:** the FESTIM Playwright specs (`tests/ui/festim-dashboard.spec.ts`, `tests/ui/festim-project.spec.ts`, `tests/ui/festim-discontinuous.spec.ts`, `tests/ui/festim-openmc-handoff.spec.ts`, `tests/ui/festim-solver-controls.spec.ts`) open the dashboard, exercise the New Project template picker and inline rename, load the `tds-demo.nuke-festim` fixture, check the tab bar and Mesh editor, run the discontinuous journey (family switch, species volume restrictions, enclosure, LTE interface, point manifold, validation, and the `model.py` preview), set the Results process count to 2 (parallel summary and `Profile1D` hazard) with a time-dependent `atol` in the preview, and run the synthetic-tally OpenMC handoff preview/apply journey at default and 800px widths, all with zero console errors. Specs run after `yarn build:browser` (Playwright starts the app on 127.0.0.1:3000; `reuseExistingServer` locally). The opt-in CAD journeys (`tests/ui/festim-cad-3d-run.spec.ts` for the surface-less `exterior` fallback, `tests/ui/festim-cad-named-surfaces.spec.ts` for two named surfaces) need `NUKE_FESTIM_E2E=1` and a CAD env (`NUKE_FESTIM_CAD_ENV`, default `nuke`); the 3D journey additionally runs the case in `NUKE_FESTIM_RUN_ENV` (default `festim-test`). They skip cleanly without the environments and restore `.nuke-ide/settings.json`.

## Conventions

- New Python tests must pass with only `pytest` + `numpy` (guarded imports); heavy dependencies are exercised by the docker image test step.
- Tests for dependency-absence guards force the absence rather than assuming the ambient environment lacks the dependency.
- UI checks assert zero console errors; widgets collapse to icon-only in narrow panels via container queries.
- Capability tests stay boot-free with fake registries and fake state managers; they never call the LLM or spawn solvers.
