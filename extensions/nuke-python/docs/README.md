# Nuke Python

Target-aware Python development workflows that work without the notebook extension: explicit file and selection execution, a persistent REPL, Ruff formatting/linting, target-aware completion/hover/definition, pytest discovery/run with Test Explorer integration and debugpy debugging. Python file support is optional and lazy; opening a Python file does not start Python tooling or collect tests.

## Guides

- [Python tools](user/python-tools.md) — running files and selections, REPL, Ruff, completion, Test Explorer, debugging, `launch.json` launch configuration and troubleshooting.
- [Developer guide](dev/index.md) — RPC contracts, process ownership, reporting plugin, debug adapter, language providers and verification.

## Quick start

Command palette entries are grouped under `Nuke Python`:

- **Nuke Python: Run Python File** — runs the active saved Python file with the selected Core interpreter, structured arguments and streamed output.
- **Nuke Python: Run Selection** — sends the selection or current line to a persistent target/workspace REPL.
- **Nuke Python: Start Python REPL** / **Stop Python** / **Stop All Python** — manage interactive and running Python work.
- **Nuke Python: Format Python Document** and **Lint Python Document** — Ruff-backed formatting and diagnostics for the active file.
- **Nuke Python: Discover Tests** and **Run Python Tests** — explicit pytest discovery and execution with node IDs and machine-readable outcomes.
- **Nuke Python: Debug Python File** — starts a Nuke-owned `nuke-python` debugpy launch for the active file and selected Core environment. See [Launch configuration](user/python-tools.md#launch-configuration) for supported fields and converting a legacy `type: "python"` entry.
- **Test Explorer** — **Nuke Python (pytest)** Refresh Tests/Run Test/Run All Tests uses the same controlled pytest event stream; it is idle until you refresh.
- **Completion, hover and Go to Definition** — requests run against the selected Core target's environment (Jedi when installed; basic keyword completions otherwise). An experimental opt-in Python language server adds type diagnostics, hover, definition and references when explicitly started (`Start Python Language Server`).

Nuke Python is optional (`NUKE_EXCLUDE_EXTENSIONS=nuke-python`; custom builds omitting it need an explicit compatible plugin profile because default `native` requires it). Nuke Python owns visible Python editor actions in the default `native` and `bridge` plugin profiles; `legacy` and `native-with-python` keep the Microsoft Python plugin as the visible editor action owner, and `minimal` prunes optional native extensions. The Nuke Python commands stay available explicitly in the palette and Tools → Python menu without duplicating toolbar buttons.
