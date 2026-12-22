# Python tools

Nuke Python provides Python execution and tooling that follow the interpreter selected in Nuke Core. It does not require Nuke Notebook and keeps Python editing usable when the notebook extension is excluded. Nothing starts Python tooling, probes environments or collects tests merely by opening a file or folder; every action below is explicit.

## Run a Python file

1. Open a saved Python file (`.py`) and select the environment in **Settings → Nuke Utils** or with **Nuke: Switch Environment**.
2. Run **Nuke Python: Run Python File** from the command palette, the **Tools → Python** menu, the editor context menu, or the file toolbar. Nuke Python owns the visible editor context menu and toolbar actions in the `bridge` and `native` plugin profiles; in `legacy` and `native-with-python` the Microsoft Python plugin keeps those visible actions, and `minimal` prunes optional native extensions.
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

## Debugging

**Nuke Python: Debug Python File** is available from the command palette, **Tools → Python**, and the editor toolbar/context menu where Nuke Python owns actions. It starts a Nuke-owned launch configuration (`type: "nuke-python"`) for the active saved Python file with the selected Core target id + revision.

- The debug adapter is debugpy's private stdio DAP adapter (`python -Xfrozen_modules=off -m debugpy.adapter`) launched with the exact target interpreter. The backend resolves the target, rejects stale/unavailable targets and validates the program path, args, cwd and env; any `python` field in a configuration is overwritten by the backend-resolved executable.
- `debugpy` must be installed in the selected environment (`pip install "debugpy>=1.8,<2"` or `conda install debugpy>=1.8,<2`). NukeIDE does not silently install it. Normal Theia debug UI provides breakpoints, stepping, variables, call stack, debug console/output and stop; the default console is `internalConsole` for redirected output.
- Launch configurations support `program` (required after `${file}` substitution), `args` (string array), `cwd` (defaults to program directory), `env` (string/null map merged with target activation `PATH`/`VIRTUAL_ENV`/`CONDA_PREFIX`), `justMyCode` (default `true`), `console` (`internalConsole`, `integratedTerminal` or `externalTerminal`), and optional `targetId`/`targetRevision` (omitted uses the Core-selected environment). Only `request: "launch"` is supported; attach, module/code launches, subprocess auto-attach and legacy Microsoft Python fields are not supported. Existing `launch.json` files are never rewritten automatically.

## Preferences

- `nuke.python.arguments` (array of strings, default `[]`): default structured arguments passed to **Run Python File**. There are no shell strings to quote; each array entry is one argv entry.

## Troubleshooting

- **Editor action hidden**: Nuke Python owns visible editor toolbar/context-menu actions only in the `bridge` and `native` plugin profiles. In `legacy` and `native-with-python` the Microsoft Python plugin remains the visible action owner; in `minimal` optional native extensions are pruned. Use the **Nuke Python** command palette entries or the **Tools → Python** menu, or launch a `bridge`/`native` profile when Nuke Python should own the editor actions. Nuke Python commands remain registered explicitly where the extension is present.
- **Missing Ruff/Pytest/debugpy/Jedi**: install the optional tool into the selected target environment (`ruff`, `pytest`, `debugpy>=1.8,<2`, `jedi>=0.18,<1`); ensure `ruff` is available on `PATH` or set `NUKE_RUFF_PATH` for Ruff. Completion has a keyword fallback; hover/definition need Jedi, debugging needs debugpy. Nuke Python does not silently install tools.
- **Debug session fails immediately**: check that `debugpy` is installed in the selected Core environment and that the target still exists/current revision; rebuilds/deletions make the target stale. Choose the environment again and retry.
- **Stale environment**: rebuilding or deleting the selected environment changes its revision; reselect the environment (the error points to **Nuke: Switch Environment**) before running.
- **Not supported**: notebook cell debugging and notebook-cell intelligence are handled separately by Nuke Notebook and are intentionally not intercepted by Nuke Python.
