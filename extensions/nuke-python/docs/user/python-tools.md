# Python tools

Nuke Python provides Python execution and tooling that follow the interpreter selected in Nuke Core. It does not require Nuke Notebook and keeps Python editing usable when the notebook extension is excluded. Nothing starts Python tooling, probes environments or collects tests merely by opening a file or folder; every action below is explicit.

## Run a Python file

1. Open a saved Python file (`.py`) and select the environment in **Settings → Nuke Utils** or with **Nuke: Switch Environment**.
2. Run **Nuke Python: Run Python File** from the command palette, the **Tools → Python** menu, the editor context menu, or the file toolbar. Nuke Python owns the visible editor context menu and toolbar actions in the default `native` and `bridge` plugin profiles; in `legacy` and `native-with-python` the Microsoft Python plugin keeps those visible actions, and `minimal` prunes optional native extensions.
3. Untitled files must be saved as `.py` files first. If the editor has unsaved changes, choose **Save and Run**, **Run Saved Version** (only when a saved file exists on disk) or **Cancel**. Execution revalidates the selected environment and file after the prompt.
4. Output streams to the **Nuke Python** output channel. The start line shows the selected interpreter target and working directory. Use **Nuke Python: Stop Python** or **Nuke Python: Stop All Python** to stop owned work; exits are reported with exit code or signal, and a SIGKILL exit notes a possible out-of-memory kill. Stopping kills the owned process group, including child processes of the script.

The working directory defaults to the script's directory. The `nuke.python.arguments` preference is a list of strings passed as structured arguments without shell interpolation or shell evaluation. A file outside the open workspace can still be run without a workspace-root containment check; files inside a workspace are validated against the workspace root. A missing, stale or unavailable environment is reported explicitly and never silently substituted.

## Run a selection and use the REPL

**Nuke Python: Run Selection** sends the active selection (or the current line when there is no selection) to a persistent REPL owned by the same target and workspace for this window's backend connection. State persists across selections and resets when the target changes, the REPL exits or you stop it. Indentation is preserved; an empty selection warns instead of executing. **Start Python REPL** starts the persistent session and reveals the **Nuke Python** output channel. **Stop Python** stops the most recent active run/REPL (or all owned work when none is tracked); **Stop All Python** stops all owned runs, REPLs and pytest jobs. Notebook cell editors are rejected and notebook cell shortcuts are never intercepted.

The REPL uses a framed runner with redirected `stdout`/`stderr`; user prints never corrupt protocol frames. Tracebacks preserve line provenance as `<selection>`, and Python exceptions/syntax errors report the traceback without killing the persistent session. Last-expression values are displayed like a Python REPL, and `_` holds the last displayed value. Selections are limited to 1 MiB. REPL state is a separate process from any notebook kernel and does not share notebook variables.

There is currently no interactive REPL input command/editor in the command palette; Start Python REPL opens the session and Run Selection drives execution through it.

## Ruff formatting and linting

- **Format Python Document** runs Ruff on the unsaved buffer with the file name and working directory for `pyproject.toml` discovery and applies one undoable edit only when formatting changed the content and the same active editor/document version is still current. It never formats on save and never saves on your behalf.
- **Lint Python Document** runs Ruff checks and publishes diagnostics to the Problems panel under the Nuke Python Ruff owner without modifying the file. Diagnostics use 1-based Ruff positions (converted to editor ranges on publish); `E`/`F` rules map to errors, `W` rules to warnings, and other rules use Ruff's severity (or info).
- If a file has syntax errors, Ruff fails, or the editor/document changes while the request is in flight, editor content and the on-disk file stay unchanged and the error or stale-result notice is shown. Configure project rules in `pyproject.toml`; NukeIDE does not rewrite user configuration. Only **Format Python Document** and **Lint Python Document** run Ruff — Ruff is not started on open or on save.

## Pytest

- **Discover Python Tests** runs an explicit pytest collection for the active test-like Python file, or prompts for a test file/directory path relative to the workspace root. **Run Python Tests** runs the active test-like file when one is active, otherwise it reuses the targets from the last successful discovery in that workspace, or prompts for a relative target. Collection never starts when a folder opens.
- The output channel shows the selected interpreter target and workspace root, then node IDs, source locations, parametrizations, pass/fail/skip/xfail/xpass outcomes, durations and bounded failure tracebacks. Import/collection errors, setup/teardown errors, empty collection, crashes, timeouts and cancellation are reported without pretending tests passed.
- **Test Explorer** provides a **Nuke Python (pytest)** controller alongside the explicit commands. **Refresh Tests** discovers tests by workspace-relative file and test case; expand the tree to run an individual test or use **Run All Tests**. Test Run state, failure messages, output and test-run cancellation use the same target/workspace identity and controlled event stream. The controller registers only where Nuke Python owns visible editor actions (`bridge`/`native`). Discovery and runs never start on folder open or workbench boot.
- Ordinary `pytest.ini`/`pyproject.toml`/`conftest.py` configuration is preserved; a small controlled reporting plugin (`-p nuke_pytest_events`) emits machine-readable JSONL events to a private per-run temporary file instead of parsing decorated terminal output. Temporary files are cleaned on every exit path. Test targets must be files/directories inside the workspace root and cannot be option flags; up to 64 targets are accepted per run. The workspace root itself is accepted as an explicit discovery target.

## Python editor intelligence

Completion, hover and **Go to Definition** for standalone Python files follow the selected Core target. Requests send the unsaved editor buffer and cursor position to a helper launched with the exact target interpreter in isolated mode (`-I`); no user code is executed for these requests.

- When `jedi` is installed in the selected environment (normally present with IPython/ipykernel), completions resolve imports and symbols from that environment, including modules in the workspace. Hover shows inferred signatures/docstrings and Go to Definition opens the resolved file/line.
- When `jedi` is absent, completion falls back to matching Python keywords and built-ins; hover/definition return nothing. NukeIDE does not silently install `jedi` into a scientific environment.
- Providers are registered only in `bridge`/`native` profiles (`nukePython.toolsActive`), so Microsoft Python remains the sole provider in `legacy`/`native-with-python`. Requests are bounded (1 MiB source, 5 s timeout, output caps) and ignored when the editor position is cancelled.

## Experimental Python language server

Nuke Python includes an opt-in BasedPyright language-server path for standalone saved Python files. Jedi remains the default and owns completion; the language server adds type diagnostics, hover, go-to-definition and references when explicitly started for the active file's trusted workspace and selected Core target.

- **Nuke Python: Start Python Language Server** requires a saved `file:` `.py`/`.pyi` file inside a workspace folder, workspace trust, the selected Core environment and the `bridge`/`native` action-owner profile. The backend independently verifies workspace trust and reads the server path from user-scope settings rather than trusting values from the editor window. No server, interpreter probe or process starts on workbench boot or folder open.
- **Nuke Python: Stop Python Language Server** stops the owned session and withdraws its providers/markers. **Nuke Python: Show Python Language Server Status** reports state, server name/version, open document count and bounded errors.
- Server resolution is backend-only: an IDE-configured user setting `nuke.python.basedPyright.serverPath` (user scope only; workspace/folder values are ignored) or `NUKE_PYTHON_BASEDPYRIGHT_SERVER`, or a target-installed `basedpyright-langserver` beside the selected interpreter. Install `basedpyright` into the selected environment (`npm`/`pip` per its docs) or configure a trusted executable path; NukeIDE never installs it automatically and does not search `PATH`.
- The server process is launched with the backend-resolved target interpreter identity/configuration (`python.pythonPath`, open-file diagnostics in standard mode), is scoped to the connection, trusted workspace root and target revision, and is cleaned up on stop, target/workspace/trust change, process death or disconnect. Trust, target and workspace changes during startup cancel or stop the session instead of leaving an outdated server running. Workspace `pyrightconfig.json`/`pyproject.toml` files that try to override `venvPath`/`venv` (or extend outside the workspace) are refused with a bounded error instead of claiming the wrong interpreter.
- While the server is active it owns hover, definition and references alongside diagnostics under the `nuke-python-basedpyright` marker owner; Jedi yields hover/definition. Failures stop the server and fall back to Jedi without dark diagnostics. Rename returns a reviewable edit preview only; NukeIDE does not apply language-server workspace edits, and server-initiated edits/commands are refused.
- Not supported in this version: completion through the language server (Jedi remains the single completion provider), rename apply, notebook-cell language-server mapping, automatic server installation or an IDE-bundled server payload.

## Debugging

**Nuke Python: Debug Python File** is available from the command palette, **Tools → Python**, and the editor toolbar/context menu where Nuke Python owns actions. It starts a Nuke-owned launch configuration (`type: "nuke-python"`) for the active saved Python file with the selected Core target id + revision.

- The debug adapter is debugpy's private stdio DAP adapter (`python -Xfrozen_modules=off -m debugpy.adapter`) launched with the exact target interpreter. The backend resolves the target, rejects stale/unavailable targets and validates the program path, args, cwd and env; any `python` field in a configuration is overwritten by the backend-resolved executable.
- `debugpy` must be installed in the selected environment (`pip install "debugpy>=1.8,<2"` or `conda install debugpy>=1.8,<2`). NukeIDE does not silently install it. Normal Theia debug UI provides breakpoints, stepping, variables, call stack, debug console/output and stop; the default console is `internalConsole` for redirected output.
- Launch configurations use the Nuke-owned `nuke-python` type and are never rewritten automatically; see [Launch configuration](#launch-configuration) for supported fields, a legacy example and unsupported requests.

### Launch configuration

Existing `.vscode/launch.json` files are never rewritten automatically. Nuke Python uses its own `nuke-python` launch type, backed by debugpy's private stdio adapter and the Core-selected interpreter target. A legacy Microsoft Python launch configuration such as:

```json
{
  "type": "python",
  "request": "launch",
  "name": "Run train.py",
  "program": "${file}",
  "args": ["--epochs", "5"],
  "cwd": "${workspaceFolder}"
}
```

can be kept as a reference and copied to a new Nuke Python entry:

```json
{
  "type": "nuke-python",
  "request": "launch",
  "name": "Nuke Python: train.py",
  "program": "${file}",
  "args": ["--epochs", "5"],
  "cwd": "${workspaceFolder}",
  "justMyCode": true,
  "console": "internalConsole"
}
```

Supported fields are `program` (required after `${file}` substitution), `args` (string array), `cwd` (defaults to program directory), `env` (string/null map merged with target activation `PATH`/`VIRTUAL_ENV`/`CONDA_PREFIX`), `justMyCode` (default `true`), `console` (`internalConsole`, `integratedTerminal` or `externalTerminal`), and optional `targetId`/`targetRevision`; omitting the target uses the Core-selected environment. The backend resolves and overwrites `python`/interpreter paths, so do not rely on a `python` field from the client. Only `request: "launch"` is supported: attach, module/code launches, subprocess auto-attach and legacy Microsoft Python-only fields are not migrated. For the quickest path, use **Nuke Python: Debug Python File** and then save the generated configuration if you need a reusable entry.

## Preferences

- `nuke.python.arguments` (array of strings, default `[]`): default structured arguments passed to **Run Python File**. There are no shell strings to quote; each array entry is one argv entry.
- `nuke.python.basedPyright.serverPath` (string, default `""`, user scope only): optional absolute path to a `basedpyright-langserver` executable/Node entrypoint for the experimental language server. Workspace/folder values are ignored; relative, missing, non-executable or shell-launcher (`.cmd`/`.bat` on Windows) paths are rejected.

## Troubleshooting

- **Editor action hidden**: Nuke Python owns visible editor toolbar/context-menu actions only in the `bridge` and `native` plugin profiles. In `legacy` and `native-with-python` the Microsoft Python plugin remains the visible action owner; in `minimal` optional native extensions are pruned. Use the **Nuke Python** command palette entries or the **Tools → Python** menu, or launch a `bridge`/`native` profile when Nuke Python should own the editor actions. Nuke Python commands remain registered explicitly where the extension is present.
- **Missing Ruff/Pytest/debugpy/Jedi**: install the optional tool into the selected target environment (`ruff`, `pytest`, `debugpy>=1.8,<2`, `jedi>=0.18,<1`); ensure `ruff` is available on `PATH` or set `NUKE_RUFF_PATH` for Ruff. Completion has a keyword fallback; hover/definition need Jedi, debugging needs debugpy. Nuke Python does not silently install tools. See [Launch configuration](#launch-configuration) for converting existing `launch.json` configurations, and [Compatibility and trust](../../../nuke-notebook/docs/user/compatibility.md#plugin-profiles-and-execution-providers) for plugin profiles and keeping personal Python plugins without conflicts.
- **Python language server unavailable**: install `basedpyright` in the selected environment so `basedpyright-langserver` sits beside the target interpreter, or set the user-scope `nuke.python.basedPyright.serverPath`. The command fails with a clear message and the notebook/editor stays on the existing Jedi path; workspace-level server paths are ignored.
- **Debug session fails immediately**: check that `debugpy` is installed in the selected Core environment and that the target still exists/current revision; rebuilds/deletions make the target stale. Choose the environment again and retry.
- **Stale environment**: rebuilding or deleting the selected environment changes its revision; reselect the environment (the error points to **Nuke: Switch Environment**) before running.
- **Not supported**: notebook cell debugging and notebook-cell intelligence are handled separately by Nuke Notebook and are intentionally not intercepted by Nuke Python; file intelligence providers ignore notebook-cell and other non-`file:` models.
