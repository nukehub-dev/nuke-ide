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
- **Frontend tests:** `npx vitest run extensions/festim-studio` covers the schema, migration, run command, Python exporter, project templates, vertex display formatting (`festim-permeation-state.test.ts`), the environment service (`festim-environment-service.test.ts`: no-environment, one-shot health probe, missing packages, selection, and check caching), and the capability fake-registry tests (`festim-capabilities.test.ts`: registration, `ok: false` before a case loads, invalid-path rejection, workspace `when` gate, plus state-wired summarize/validate with enclosure/interface/manifold presence counts, SNES log triage thresholds, bounded log tails, scoped preview/apply for materials, species, boundary conditions, settings, mesh, and enclosures with stale and cross-domain rejection, and unsafe-input refusal).
- **Catalog drift:** `npx vitest run extensions/nuke-ai/src/browser/agent/nuke-capability-catalog.test.ts` verifies every `nuke.festim.*` catalog entry (prompt line budget, tool names, diagnostics and MCP allowlists). The dashboard reads reuse the four catalogued diagnostics tools; the scoped preview/apply pairs add chat-only entries and stay out of the MCP read-only allowlist.
- **Python tests:** `yarn test:python` runs the minimal profile (`pytest` + `numpy`) including forced-absence guards. Full-dependency runs use the docker image profile (`NUKE_TEST_PYTHON`, `NUKE_E2E_FESTIM=1`); any real FESTIM run is opt-in and skips cleanly without the environment, asserting the `TotalVolume`/`AverageVolume` CSV shape plus the `Profile1DExport` series and the field-file existence/non-empty check. E2E tests carry `@pytest.mark.e2e` and never rely on machine-specific paths.
- **UI checks:** the FESTIM Playwright specs (`tests/ui/festim-dashboard.spec.ts`, `tests/ui/festim-project.spec.ts`) open the dashboard, exercise the New Project template picker and inline rename, load the `tds-demo.nuke-festim` fixture, check the tab bar and Mesh editor, and verify the tab bar wraps without an x-scrollbar at an 800px viewport with zero console errors. Specs run after `yarn build:browser` (Playwright starts the app on 127.0.0.1:3000; `reuseExistingServer` locally).

## Conventions

- New Python tests must pass with only `pytest` + `numpy` (guarded imports); heavy dependencies are exercised by the docker image test step.
- Tests for dependency-absence guards force the absence rather than assuming the ambient environment lacks the dependency.
- UI checks assert zero console errors; widgets collapse to icon-only in narrow panels via container queries.
- Capability tests stay boot-free with fake registries and fake state managers; they never call the LLM or spawn solvers.
