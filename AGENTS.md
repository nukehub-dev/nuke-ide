# Nuke Agent Doc (NAD) Framework

## Purpose

Binding work contract for AI agents and human contributors working on NukeIDE.

## Ownership

This root `AGENTS.md` owns the NAD hierarchy, project-wide workflow rules, and cross-domain standards. Domain-specific guidance lives in child `AGENTS.md` files listed in the Child NAD Index.

## NAD Core Contract

- `AGENTS.md` files are binding work contracts for their subtrees.
- Work products, source materials, instructions, records, assets, and durable docs must stay understandable from the nearest applicable `AGENTS.md` plus every parent `AGENTS.md` above it.

### Read Before Editing

1. Read this root `AGENTS.md`.
2. Identify every file or folder you expect to touch.
3. Walk from the repository root to each target path.
4. Read every `AGENTS.md` found along each route.
5. If a parent `AGENTS.md` lists a child `AGENTS.md` whose scope contains the path, read that child and continue from there.
6. Use the nearest `AGENTS.md` as the local contract and parent docs for repo-wide rules.
7. If docs conflict, the closer doc controls local work details, but no child doc may weaken NAD.

### Update After Editing

Every meaningful change requires a NAD pass before the task is done.

Update the closest owning `AGENTS.md` when a change affects:

- purpose, scope, ownership, or responsibilities
- durable structure, contracts, workflows, or operating rules
- required inputs, outputs, permissions, constraints, side effects, or artifacts
- user preferences about behavior, communication, process, organization, or quality
- `AGENTS.md` creation, deletion, move, rename, or index contents

Update parent docs when parent-level structure, ownership, workflow, or child index changes. Update child docs when parent changes alter local rules. Remove stale or contradictory text immediately. Small edits that do not change behavior or contracts may leave docs unchanged, but the NAD pass still must happen.

### Docs and Changelog Pass

`AGENTS.md` updates do not cover user/dev documentation. In the same change, also update:

- **User/dev docs** when a change alters user-visible or developer-facing behavior — features, UI, RPC/protocol contracts, settings, file formats, workflows. Product docs live in `docs/*.md`; extension docs are the source of truth under `extensions/<name>/docs/` (`user/` and `dev/`), read in-IDE by `extensions/nuke-docs`. See `docs/AGENTS.md`.
- **`CHANGELOG.md`** (`Unreleased`, Keep a Changelog format) for every user-visible addition, change, or fix — the release flow extracts release notes from it, so an unlogged feature never reaches users.
- New entries go under `Unreleased` in the single matching `### Added` / `### Changed` / `### Fixed` / `### Removed` section (never per-extension sub-sections), sorted by extension prefix. One bullet per feature/fix, one line, max ~140 cols: `<extension>: <what + user-visible effect>` (e.g. `nuke-visualizer: native 3D output viewers render in-IDE with instant color-by`). No implementation internals, file names, perf numbers, or history — detail lives in `extensions/<name>/docs/user/`. Never edit released `## [x.y.z]` sections.

Internal refactors, bug fixes with no behavior change, and test-only work need neither.

Docs are part of the behavior contract. Commands, menu paths, labels, controls, empty states, package pins, file formats, and screenshots are user-visible behavior: update the owning pages in the same change and run the checks in `docs/AGENTS.md`. Formatter, link, and image-manifest checks cannot detect stale prose — compare changed labels and states with the source.

## Hierarchy

- Root `AGENTS.md` is the NAD rail: project-wide instructions, global preferences, durable workflow rules, and the top-level Child NAD Index.
- Child `AGENTS.md` files own domain-specific instructions and their own Child NAD Index.
- Each parent explains what its direct children cover and what stays owned by the parent.
- The closer a doc is to the work, the more specific and practical it must be.

## Child Doc Shape

Create a child `AGENTS.md` when a folder becomes a durable boundary with its own purpose, rules, responsibilities, workflow, materials, or quality standards.

Default section order:

- Purpose
- Ownership
- Local Contracts
- Work Guidance
- Verification
- Child NAD Index

## Style

- Keep docs concise, current, and operational.
- Document stable contracts, not diary entries.
- Put broad rules in parent docs and concrete details in child docs.
- `AGENTS.md` bullets stay short (max ~3 lines, ~140 cols): stable rule + pointer (`see docs/dev/<topic>.md`). Subsystem detail, command lists, deleted-symbol history, and migration notes live in `extensions/<name>/docs/dev/`, never in `AGENTS.md`.
- Prefer direct bullets with explicit names.
- Do not duplicate rules across many files unless each scope needs a local version.
- Delete stale notes instead of explaining history.
- Trim obvious statements, repeated rules, misplaced detail, and warnings for risks that no longer exist.

## Closeout

1. Re-check changed paths against the NAD chain.
2. Update nearest owning docs and any affected parents or children.
3. Refresh every affected Child NAD Index.
4. Remove stale or contradictory text.
5. Scan changed tracked files for `.research/`, Wave/phase IDs, feature IDs, brief/roadmap citations, and
   replace them with the durable technical name (domain notation such as MGXS `P0`, `Q1/Q3`, `F1`, and
   capture phase stays).
6. Run existing verification when relevant.
7. Report any docs intentionally left unchanged and why.

## User Preferences

When the user requests a durable behavior change, record it here or in the relevant child `AGENTS.md`.

- Do not commit or push changes unless the user explicitly asks; leave completed work uncommitted for review.
- Never reference `.research/`, Wave/phase IDs, planning briefs, or roadmap labels in tracked source,
  tests, docs, or comments, except the tracked `.research/AGENTS.md` contract. Describe the stable technical
  contract instead; planning material stays local and gitignored.
- Use the shared nuke-essentials `Tooltip` for product hover/focus tooltips. Native `title` attributes are
  not the product tooltip and must not be used for UI hints.
- Keep a domain icon one coherent glyph. Do not compose detached symbols (for example a grid plus bars) into
  a single icon; redraw it as one shape.
- Keep domain-standard notation where renaming would reduce correctness: MGXS `P0`, quartiles `Q1/Q3`,
  `F1`, and DOM capture phase are not planning labels.

---

## NukeIDE Project Guidance

## Required tooling

Install once before making changes:

- **Node.js** >= 24.0.0 and **Yarn** 1.x (`>=1.7.0 <2`). Dependencies install with `yarn` (yarn workspaces + lerna 10).
- **Python** 3.13 with `pip install -r requirements-dev.txt` (pytest, numpy, ruff). Only needed for the extension Python backends and their tests; the TypeScript build does not need it.
- **Docker** (optional) for the containerized browser deployment in `applications/docker/`.

## Before committing

Run these from the repo root. They are the canonical "did I break anything" checks:

```bash
yarn lint             # prettier --check (TS/JS/JSON/MD/YAML/CSS) + ruff check + ruff format --check
yarn test:python      # pytest suites for the extension Python backends
npx lerna run build   # compile all extensions (tsc typecheck)
```

Notes:

- `yarn format` and `yarn format:python` auto-fix formatting (prettier --write, ruff check --fix + ruff format).
- Formatter configs: `.prettierrc.json` (Theia style: 4-space, single quotes, no trailing commas, width 140), `ruff.toml` (py313, width 100), `.editorconfig` mirrors both.
- Full application bundles are heavy: `yarn build:browser` / `yarn build:electron` run the Theia esbuild bundler. Prefer `npx lerna run build` for a fast compile check.

## UI smoke tests (Playwright)

- `tests/ui/` holds the Playwright GUI smoke suite (`playwright.config.ts` at root). Run it with `yarn test:ui`; it starts the built browser app itself via the config's `webServer` (`yarn --cwd applications/browser start ../..` — repo root as workspace, on 127.0.0.1:3000, `reuseExistingServer` locally) and tears it down afterwards. Quick Open file search needs the workspace open, and the first search warms the index — specs opening files must tolerate a slow first query.
- Prerequisites: `yarn build:browser` first (the suite tests the bundled app), and `npx playwright install chromium` once to download the browser (the npm package `@playwright/test` does not include it).
- Suite conventions: no testing-only hooks in the app — selectors use Theia/lumino ids and widget classes (`#theia-app-shell`, `.simulation-dashboard`, widget root classes); the Command Palette is driven with `Ctrl+Shift+P` plus the `>` command prefix (F1 is a browser help shortcut in headless Chromium and the quick-open searches files without `>`); every spec collects console severity-`error` + pageerror messages and asserts zero. Tiny committed fixtures live in `tests/ui/fixtures/`. Artifacts (`test-results/`, screenshots/traces on failure) are gitignored.
- `yarn test:mcp` runs the opt-in MCP enable → real-client → disable smoke (`NUKE_MCP_E2E=1`). It changes local IDE user settings, so it is not part of `yarn test:ui`.
- `NUKE_FESTIM_E2E=1 npx playwright test tests/ui/festim-cad-3d-run.spec.ts` runs the opt-in CAD → FESTIM 3D case: a
  CAD component is meshed for FESTIM, completed, run, and opened in the field viewer. `tests/ui/festim-cad-named-surfaces.spec.ts`
  covers the named-surface companion (two facet tags, two surface subdomains, distinct front/back boundary conditions), and
  `tests/ui/festim-cad-mesh-options.spec.ts` covers the mesh-options dialog (units, per-volume refinement, range validation),
  the post-build quality review, and the handoff's quality/region annotations.
  All need a CAD env (default `nuke`, `NUKE_FESTIM_CAD_ENV`); the 3D case also runs in a FESTIM env (default `festim-test`,
  `NUKE_FESTIM_RUN_ENV`). They switch environments through the UI and restore `.nuke-ide/settings.json` plus run artifacts afterwards.
  Run the CAD specs with `--workers=1` when combined; they share the CAD tessellation cache.
- CI runs it weekly via `.github/workflows/ui-smoke.yml` (build → boot → tests → artifact on failure); it is not part of per-PR CI because the browser bundle is heavy.

## CI/CD

GitHub Actions workflows under `.github/workflows/`:

- `ci.yml` — fast checks on every push/PR: prettier + ruff (`yarn lint`), docs screenshot manifest (`yarn docs:screenshots:check`), extension compile (`npx lerna run build`), pytest with coverage in the full CAD/OpenMC conda env (the 94% gate runs there), and vitest. This must stay green.
- `jupyterlab-interop.yml` — dedicated two-way JupyterLab interoperability gate (`scripts/jupyterlab_interop_gate.py`, `nbclient`/`jupyterlab`/`jupyter_server` + notebook runtime); fails if any required test skips. Runs on notebook Python/test changes, weekly and manual dispatch.
- `build.yml` — Electron packaging for Linux/Windows/macOS and draft GitHub Releases on `v*` tags.
- `docker.yml` — all-in-one container build + smoke test matrix over `legacy` and `native` profiles; runs on changes to `applications/docker/` or dependency manifests, weekly, and on manual dispatch. Each profile builds with its `NUKE_PLUGIN_PROFILE`, verifies baked/runtime profile contract and fail-closed mismatch, checks deployed plugin inventory, runs Python env imports, the extension pytest suite in-image, the converter check (`applications/docker/render_smoke_test.py` — the headless VTK converter seam unit tests skip), and an IDE boot check. Green builds archive profile-aware dependency snapshots (`dependency-snapshot` legacy, `dependency-snapshot-native`); a separate job opens/updates an `upstream-regression` issue when a scheduled weekly run fails.
- `ui-smoke.yml` — weekly Playwright GUI smoke (`yarn test:ui`): bundles the browser app, boots it in headless Chromium, and runs `tests/ui/` (boot console errors, dashboard tabs, dedicated windows, controlled selects). Uploads `test-results/` on failure; node_modules cache uses the `ui-smoke-yarn-` prefix (never `ci-yarn-`/`build-yarn-` — scriptless installs must not collide, see pitfalls). The scriptless install skips the lerna prepare build, so the workflow compiles explicitly (`npx lerna run build`) and rebuilds native modules (cpu-features/keytar/drivelist/@theia/ffmpeg) before bundling — without both, the bundle fails on `*/lib/...` and `*.node` resolves.
- `upstream-latest.yml` — weekly early-warning job: builds the backend conda env straight from `environment.yml` (everything floats except deliberate pins) and runs pytest + the converter smoke test headless on the runner. Catches a breaking upstream release before it reaches a pin bump; failures open/update an `upstream-regression` issue.
- `openmc-dev.yml` — weekly early-warning job against the _development_ OpenMC: checks out `openmc-dev/openmc@develop` (its default branch), builds libopenmc from source (cached by upstream SHA — skipped when develop hasn't moved, incremental on a new SHA), `pip install .` (openmc's own deps incl. `endf` come from PyPI; plus `pytest` + `vtk` wheels), downloads the NNDC HDF5 / ENDF-B-VII.1 / ENDF-B-VII.1-PWR-chain data (same tarballs OpenMC's own CI uses, cached), then runs `yarn test:python:full` and the openmc-studio vitest e2e with the same env gates we use locally. Failures open/update an `upstream-regression` issue.
- `openfoam-solver.yml` — weekly (plus manual dispatch) pinned solver-verification job for OpenFOAM Studio: restores or builds the managed ESI OpenFOAM v2606 + foamForNuclear v2512 toolchain (cached by version + installer hash), asserts the environment actually reports ready (gated tests must not pass by skipping), then runs the guided FFN e2e and real-environment template builds. Not a per-PR check; failures open/update an `upstream-regression` issue on scheduled runs.

## Releases

1. Move anything releasable under `CHANGELOG.md`'s `Unreleased` into a new `## [x.y.z] - YYYY-MM-DD` section (Keep a Changelog format; hand-curated, not generated).
2. `yarn bump-version <x.y.z>` (runs `scripts/bump-version.js`: lerna.json + every app/extension `package.json` and their internal dependency versions).
3. Run the pre-commit checks (`yarn lint`, `yarn test:python`, `npx lerna run build`), commit, then `git tag v<x.y.z>`.
4. Pushing the tag triggers `build.yml`, which drafts the GitHub Release. The release body is extracted automatically from the tag's `CHANGELOG.md` section (GitHub's auto-generated notes are PR-based and useless for this trunk-based repo), so the changelog entry is what users read.

## Coverage

Tiered policy; the project does not chase one uniform percentage.

- **Logic layer** (Python parsers/converters/services/command handlers, TS pure helpers): measured and ratcheted. `.coveragerc` holds `fail_under` — it may only go UP; bump it whenever the baseline improves.
- **Rendering layer** (headless VTK converter modules, plugin glue): excluded in `.coveragerc`; covered by error-path contract tests and the docker smoke test instead.
- Run `yarn test:python:cov` for the Python report (writes `coverage.xml`) and `yarn test:ts` for vitest.
- `yarn test:python:full` runs the suite against a full-dependency Python (integration tests execute instead of skipping). Point it at an env with openmc/h5py/vtk via `NUKE_TEST_PYTHON`, e.g. `NUKE_TEST_PYTHON=$HOME/.conda/envs/nuke/bin/python yarn test:python:full` (set `OPENMC_CROSS_SECTIONS` for tests that run models). The docker image test step exercises the same profile in CI.
- **E2E layer** (real OpenMC runs, full profile only): `extensions/openmc-studio/tests/e2e/` (pytest, driver-level: pincell fixtures built with the openmc API, real CMFD/depletion/k-eff-search/volume/MGXS/collision-track runs, DAGMC asset checks, native plotting via C++ plot mode), `extensions/openmc-studio/src/node/e2e/` (vitest, project-level: small `.nuke-openmc` fixtures → migration → XML generation → real runs; `codegen-run.test.ts` additionally executes the exporter's generated `model.py`), and `extensions/nuke-cad/tests/e2e/` (pytest: labeled pincell → STEP → imprinted DAGMC h5m → real OpenMC run asserting zero lost particles; GUI-document gates for the tokamak and W7X coil documents → manifest → imprinted h5m → OpenMC run, plus a per-solid drift check of the W7X coils against a developer-local reference STEP, an e2e build of the generated 15-body/55-instance W7-X project, the 4/6-module coil studies (45/65 solids, simulation export blocked), and the self-contained native coil shape study (50 solids, no STEP)). Env vars — all optional (tests skip cleanly when unset): `NUKE_TEST_PYTHON` (env python; its `bin/openmc` runs the binary), `OPENMC_CROSS_SECTIONS` (openmc-standard, needed for any model run), `NUKE_E2E_CHAIN` (depletion chain, only for depletion e2e), `NUKE_E2E_ENDF` (ENDF-B library dir with `decay/` `nfy/` `neutron(s)/`, only for the ENDF-mode chain-builder e2e), `NUKE_E2E_W7X_STEP` (reference W7-X STEP path, used by the W7X drift and generator e2e — the STEP itself is never committed). The W7X-scale suites (`test_w7x_performance.py`, `test_w7x_dagmc_e2e.py`) are additionally opt-in via `NUKE_CAD_W7X_PERF=1` / `NUKE_CAD_W7X_GATE=1` (the ×50 pattern fuse takes ~45 min) with `*_COUNT` overrides for partial runs. Get nuclear data from the official OpenMC data libraries (openmc.org) or the docker image's environment; the DAGMC test asset is committed at `tests/e2e/assets/fuel_pin.h5m`. No machine-specific paths anywhere in the layer. Every e2e test skips cleanly in the minimal profile, so minimal CI is unaffected; e2e tests carry the `@pytest.mark.e2e` marker.
- New Python tests must pass with only `pytest` + `numpy` installed (use `pytest.importorskip`/guarded imports for heavy deps); the full-dependency profile is exercised by the docker image test step. Tests for dependency-absence guards must force the absence (monkeypatch `sys.modules` entries to `None` or module-level `HAS_*` flags to `False`) rather than assume the ambient environment lacks the dependency, so they pass in both profiles.

## Architecture pointer

High-level layout; see the Child NAD Index below for domain-specific details.

- `applications/` — IDE shells: Theia browser app, Electron desktop app, Docker deployment.
- `extensions/` — custom Theia extensions; several ship Python backends under `python/` with pytest suites under `tests/python/`.
- `docs/` — product documentation (read natively in the IDE by `extensions/nuke-docs`).
- `resources/` — static assets (logos, preload templates, tips/quotes).
- `scripts/` — Node build/utility scripts (preload generation, version bumps, css copy, electron patch, colormap-library generation).
- `configs/` — shared `base.tsconfig.json`.
- `plugins/` — downloaded Theia `.vsix` plugins (generated; populated by `yarn download:plugins`).

## Common pitfalls

- **Never edit generated artifacts**: `extensions/*/lib/`, `applications/*/lib/`, `**/src-gen/`, `gen-esbuild*.mjs`, `*.tsbuildinfo`, `plugins/`, `resources/preload.html` (from `resources/preload.template.html`), and `extensions/nuke-cad/src/common/samples/*.json` (from the canonical e2e fixtures; see `extensions/nuke-cad/AGENTS.md`).
- **Theia notebook fixes live in tracked patches**: `patches/@theia+notebook+1.78.0.patch` and `patches/@theia+plugin-ext+1.78.0.patch` are applied by `postinstall` via `patch-package` and cover notebook lifecycle, dirty-discard reopen, cell-list performance, output-webview and cell-document disposal; keep `src/**` and `lib/**` edits in sync and preserve both patches when upgrading Theia packages.
- **Python dependencies are version-pinned per extension**: `packages.json` carries the supported `minVersion`/`maxVersion` line plus a `condaSpec`/`pipSpec` range, mirrored in `applications/docker/environment.yml`. Below the minimum blocks; above the maximum warns so a manually installed newer version stays usable. Bump a pin only with an API audit (see `extensions/AGENTS.md`).
- **New extensions must be registered** as dependencies in both `applications/browser/package.json` and `applications/electron/package.json`, and in the `REQUIRED`/`OPTIONAL` registry in `scripts/extension-catalog.js` (with their local extension dependencies; re-exported by `scripts/with-extension-set.js`), or they will not ship.
- **Optional extensions are selectable at build time**: `NUKE_EXTENSIONS=<allow-list|all>` / `NUKE_EXCLUDE_EXTENSIONS=<deny-list>` prune optional extensions from `yarn build:browser` / `yarn build:electron(:prod)` and the docker image (build args, passed through by `compose.yml`); unset variables bundle everything except `nukelab-integration`, which only applies to NukeLab deployments and is opt-in (`NUKE_EXTENSIONS=all`). `nuke-core`/`nuke-essentials` are always required; local dependency closure is automatic. Preview the resolved set with `yarn ext:list`. The build writes `applications/<app>/lib/extension-set.json`; `nuke-docs` hides excluded extension pages from nav/search, while their content still resolves for product cross-links.
- **Plugin staging verifies the pinned inventory and versions**: `scripts/plugin-profiles.js` resolves compatibility providers from the pinned manifest (`scripts/compatibility-plugins.json`, all eight Microsoft provider IDs pinned to exact URLs for explicit compatibility profile downloads), rejects unexpected plugins outside the pinned closure, refuses unsafe staging trees, and enforces exact pinned compatibility versions/completeness across download, staging, launch and packaged runtime. `check-runtime` fails closed on plugin/profile/extension-set mismatch; Electron packaging validates every profile. Keep CI plugin caches profile-aware on exact keys (Electron packaging defaults to the native profile).
- **Plugin profiles are separate from extension selection**: `NUKE_PLUGIN_PROFILE=legacy|bridge|native|native-with-python|minimal` drives `scripts/plugin-profiles.js` staging/verification, profile-aware `scripts/download-plugins.js`, `scripts/start-with-plugin-profile.js` launch directories, backend feature gating and `scripts/with-extension-set.js` compatibility checks. `native` is the default runtime profile (native notebook execution and Nuke Python actions, no Microsoft providers staged); standard `yarn download:plugins` fetches only the native built-ins (keeping the built-in `.ipynb` serializer, notebook renderers and Python grammar plugins), verifies a complete isolated plugin tree (including `main`/`browser`/renderer entrypoints) before atomically replacing `plugins/`, refuses symlinked roots, and omits/prunes only confirmed build-owned pinned providers while preserving unrelated entries. Explicit `NUKE_PLUGIN_PROFILE=legacy` (or `--profile legacy`) downloads the pinned compatibility providers for rollback builds and `bridge`/`native-with-python` use their own profile downloads; launches always stage isolated per-launch trees so later downloads cannot disturb active IDEs. Unset resolves to `native`, unknown values fail with actionable guidance across Core/scripts/launch paths, and incompatible profile/extension requests fail explicitly. See `extensions/nuke-notebook/docs/user/compatibility.md` and `extensions/nuke-notebook/docs/dev/profiles.md`.
- **Extension Python code is not pip-installed**; tests put `extensions/<name>/python/` on `sys.path` via `tests/python/conftest.py`. Keep imports package-relative to that layout (`nuke_viz.*`, `plugins.*`, top-level service modules).
- **Do not remove "unused" Python imports blindly**: some top-level imports are deliberate dependency probes that must fail fast (e.g. `import vtk` in `dagmc_viz.py`). These carry `# noqa: F401` comments.
- **`yarn install` runs `lerna run prepare`** (full extension rebuild) via the root `prepare` script; use `yarn install --ignore-scripts` when only the lockfile/node_modules must change, and run `yarn patch-package --error-on-fail` before compiling because `--ignore-scripts` also skips the postinstall Theia patches.
- **`--ignore-scripts` also skips native module builds** (`keytar`, `cpu-features`, `@theia/ffmpeg`, `ssh2`, etc.); a following app bundle then fails with `Can't resolve '../build/Release/keytar.node'` (or `cpufeatures.node`), and `theia build` for Electron crashes in `checkFfmpeg` with `Cannot find module '../build/Debug/ffmpeg.node'`. Repair with `(cd node_modules/<mod> && npm run install)`, or `npx node-gyp rebuild` for `@theia/ffmpeg` (no install script — npm/yarn normally compile its `binding.gyp` via the implicit node-gyp install). In CI, `ci.yml` caches use the `ci-yarn-` prefix precisely so `build.yml`'s `${{ runner.os }}-yarn-` restore-keys cannot pick up scriptless node_modules; `build.yml`'s Linux job additionally rebuilds `cpu-features`/`keytar`/`@theia/ffmpeg` after install.
- **Keep `**/ssh2` pinned in root `resolutions`**: multiple ssh2 copies (hoisted + nested under `@theia/remote`) each build `sshcrypto.node`, and the bundler fails with `Conflict: Multiple assets emit different content to the same filename native/sshcrypto.node`.
- **Theia does not read VS Code's `button.secondary*` theme keys**: `.theia-button.secondary` is styled from Theia-native `secondaryButton.background/foreground/hoverBackground`. Themes must define both key families or secondary buttons fall back to Theia's slate-navy default.
- **Theia CSS variables preserve case**: `--theia-<colorId>` only replaces dots with dashes (`focusBorder` → `--theia-focusBorder`). Kebab-case guesses like `--theia-focus-border` or `--theia-input-placeholder-foreground` resolve to nothing.
- **Theia 1.78 packages are ESM-only; extensions stay CommonJS**: `configs/base.tsconfig.json` uses `module: commonjs`, `moduleResolution: bundler`, and `esModuleInterop` for TS 7 to resolve Theia exports without converting extensions; keep Electron aligned with `@theia/electron`'s required range.

## Child NAD Index

- `applications/AGENTS.md` — browser/Electron/Docker IDE shells, generated frontend code, packaging.
- `docs/AGENTS.md` — product documentation conventions and the in-IDE docs widget contract.
- `extensions/AGENTS.md` — shared Theia extension conventions (layout, DI, RPC, build, docs).
  - `extensions/nuke-core/AGENTS.md` — shared services, environment subsystem, and the Nuke Tools sidebar.
  - `extensions/nuke-ai/AGENTS.md` — AI runtime integration and the capability tool bridge.
  - `extensions/nuke-docs/AGENTS.md` — in-IDE docs widget, docs server, and read-only docs capabilities.
  - `extensions/nuke-notebook/AGENTS.md` — native `.ipynb` notebooks, kernel execution, safe output and results workflows.
  - `extensions/nuke-python/AGENTS.md` — target-aware Python run, REPL, Ruff, pytest and debugger workflows.
  - `extensions/nuke-visualizer/AGENTS.md` — visualization plugin framework and its Python backend.
  - `extensions/openmc-studio/AGENTS.md` — OpenMC workspace extension and its Python backend.
  - `extensions/nuke-cad/AGENTS.md` — parametric CAD / meshing / FEM extension and its Python backend.
  - `extensions/festim-studio/AGENTS.md` — FESTIM finite-element transport workbench and its Python backend.
  - `extensions/openfoam-studio/AGENTS.md` — foamForNuclear/OpenFOAM nuclear multiphysics bridge and guided case workbench.
