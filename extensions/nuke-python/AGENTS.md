# Nuke Python

## Purpose

Target-aware Python development workflows: explicit file/selection execution, persistent REPL, Ruff formatting/linting, target-aware completion/hover/signature/definition for files and notebook cells, pytest discovery/run with Theia Test Explorer integration and debugpy debugging.

## Ownership

All files under `extensions/nuke-python/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- Python tooling stays optional and lazy: no interpreter probe, language server, pytest collection or debug adapter starts on workbench boot or on folder open. Discovery, runs, completion requests and debug sessions require explicit user action.
- Core resolves the exact interpreter target by opaque id + revision; never accept executable paths from the frontend and never fall back through `detectPythonWithRequirements` for user code.
- Run files and selected code with structured argv, shell disabled, explicit cwd policy and streamed output. Never paste uncontrolled multiline source into a shell; selection REPLs use the framed runner in `python/repl_runner.py`.
- Diagnostics and formatting use one owner per concern; do not force format-on-save or rewrite user `python.*`/pyproject configuration. Failures leave editor content and files unchanged.
- Pytest running uses a controlled reporting plugin producing machine-readable events; do not parse decorated terminal output. Collection is never automatic on folder open.
- Editor intelligence uses `python/completion_helper.py` with the exact target in isolated mode (`-I`), one bounded JSON request/response, source parsing only and optional Jedi with a keyword/builtin fallback; Monaco providers register for Python editors at startup and perform no work until requested. Completion, hover and signature help also cover notebook cells over prior Python cells plus the notebook's selected/suggested native kernel target; never route cells to Core's file target or fall back to Core-selected file intelligence.
- Experimental BasedPyright language server is explicit-start only, scoped to connection + trusted workspace root + exact target revision, and never starts on boot/folder open. The backend independently authorizes workspace trust and the server path from authoritative user-scope preferences/env or a target-installed executable (never frontend-supplied trust/paths or workspace values), revalidates after initialize and during requests, supersedes older pending starts on a newer start, scopes session-specific stops/cleanup to only that session (never canceling pending newer starts), and cancels all pending starts only on owner-level stop/dispose or trust/workspace/target change. Frontend stop/cancel notifies the backend immediately and a start token spans replacement shutdown so Stop during replacement prevents the replacement from launching. Reject workspace venv overrides and out-of-workspace extends; bound framing/queue/timeouts, drop stale sessions/replies, clean owned process groups, refuse server-initiated edits and never apply rename workspace edits (preview only). Jedi remains default completion owner; LSP owns diagnostics/hover/definition/references only while active and withdraws on failure. See `docs/dev/index.md`.
- Debugging uses the Nuke-owned `nuke-python` launch configuration type, private stdio DAP through `python -m debugpy.adapter` and the backend-resolved target executable; any frontend-supplied `python` path is ignored and overwritten. No public listener, silent attach or dependency on external Python extensions; existing launch.json files are preserved.
- Test Explorer registers a Nuke pytest `TestController` after layout readiness; refresh, run, cancel and failure mapping are explicit and bounded. Keep test node IDs scoped by workspace and target revision.
- `src/common/nuke-python-protocol.ts` owns wire DTOs; `src/common/nuke-python-intelligence.ts` owns intelligence DTOs; requirements live in `src/common/packages.json` and mirror Core registry and Docker environment entries.
- Nuke Tools registers one top-level Python category (Run, Quality, Tests) from existing command ids/labels with synchronous editor/workspace prerequisites; contextual shortcuts resolve the shell-selected main widget and `EditorManager` without stale editor fallback or async probes. See `docs/user/python-tools.md` and `docs/dev/index.md`.

## Work Guidance

- Follow `extensions/AGENTS.md` for layout, DI, CSS and license headers.
- Coordinator owns module wiring files, manifests, app registration, CI, changelog and docs indexes.
- Nuke Python always owns visible Python editor actions when installed: editor context menu/toolbar items, Nuke Tools Python entries, language providers, pytest TestController, language-server commands and debugger actions.

## Verification

```bash
npx lerna run build --scope nuke-python
npx vitest run extensions/nuke-python
yarn test:python
yarn lint
```

## Child NAD Index

- None
