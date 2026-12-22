# Nuke Python

## Purpose

Target-aware Python development workflows independent of notebooks: explicit file/selection execution, persistent REPL, Ruff formatting/linting, target-aware completion/hover/definition, pytest discovery/run with Theia Test Explorer integration and debugpy debugging.

## Ownership

All files under `extensions/nuke-python/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- Python tooling stays optional and lazy: no interpreter probe, language server, pytest collection or debug adapter starts on workbench boot or on folder open. Discovery, runs, completion requests and debug sessions require explicit user action.
- Core resolves the exact interpreter target by opaque id + revision; never accept executable paths from the frontend and never fall back through `detectPythonWithRequirements` for user code.
- Run files and selected code with structured argv, shell disabled, explicit cwd policy and streamed output. Never paste uncontrolled multiline source into a shell; selection REPLs use the framed runner in `python/repl_runner.py`.
- Diagnostics and formatting use one owner per concern; do not force format-on-save or rewrite user `python.*`/pyproject configuration. Failures leave editor content and files unchanged.
- Pytest running uses a controlled reporting plugin producing machine-readable events; do not parse decorated terminal output. Collection is never automatic on folder open.
- Editor intelligence uses `python/completion_helper.py` with the exact target in isolated mode (`-I`), one bounded JSON request/response, source parsing only and optional Jedi with a keyword/builtin fallback; providers register only when `nukePython.toolsActive` is true.
- Debugging uses the Nuke-owned `nuke-python` launch configuration type, private stdio DAP through `python -m debugpy.adapter` and the backend-resolved target executable; any frontend-supplied `python` path is ignored and overwritten. No public listener, silent attach or hard dependency on `ms-python.python`; existing launch.json files are preserved.
- Test Explorer registers a Nuke pytest `TestController` only in action-owner profiles after profile info/layout readiness; refresh, run, cancel and failure mapping are explicit and bounded. Keep test node IDs scoped by workspace and target revision.
- `src/common/nuke-python-protocol.ts` owns wire DTOs; `src/common/nuke-python-intelligence.ts` owns intelligence DTOs; requirements live in `src/common/packages.json` and mirror Core registry and Docker environment entries.

## Work Guidance

- Follow `extensions/AGENTS.md` for layout, DI, CSS and license headers.
- Coordinator owns module wiring files, manifests, app registration, CI, changelog and docs indexes.
- Gate visible editor actions on `nukePython.toolsActive`, true only in `bridge` and `native` action-owner profiles; `legacy` and
  `native-with-python` keep Microsoft Python actions and `minimal` prunes optional native extensions (see `src/common/nuke-plugin-profile.ts`).

## Verification

```bash
npx lerna run build --scope nuke-python
npx vitest run extensions/nuke-python
yarn test:python
yarn lint
```

## Child NAD Index

- None
