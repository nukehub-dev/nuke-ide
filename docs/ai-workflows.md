# AI Workflows

NukeAI is an optional layer over the same domain tools you use by hand. CAD, OpenMC Studio, FESTIM Studio, OpenFOAM Studio, the visualizer, and the documentation widget publish read-only context and typed capabilities; NukeAI turns them into chat tools and, where the domain hosts it, Ask AI menus and reviewable edits. Without NukeAI those product surfaces keep working; only the AI controls disappear.

## Where AI appears

| Surface         | Entry points                                                                                                                                            | Details                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Nuke CAD        | **NukeAI actions** beside viewport **Search**, **CAD Edit Review**                                                                                      | [CAD AI actions](../extensions/nuke-cad/docs/user/gui-modeler.md#ask-ai-and-context)               |
| OpenMC Studio   | Dashboard **Ask AI about this project** and **Create with AI**, **AI review**, Explain/Fix with AI on validation, CSG, DAGMC, and tallies               | [OpenMC dashboard](../extensions/openmc-studio/docs/user/simulation-dashboard.md#simulation-tab)   |
| FESTIM Studio   | Header **Create with AI**, Results **Ask AI about this case**, **Explain** and **Fix with AI**, **NukeAI changes**, run/sweep plans                     | [FESTIM dashboard](../extensions/festim-studio/docs/user/simulation-dashboard.md#nukeai-authoring) |
| OpenFOAM Studio | Dashboard **Ask AI about this case** menu and **Create with AI**, **Explain this finding** / **this study** / **this evidence**, run and view proposals | [NukeAI in OpenFOAM Studio](../extensions/openfoam-studio/docs/user/nukeai.md#ask-ai-menu)         |
| Nuke Visualizer | DAGMC and statepoint **NukeAI actions**, **Apply Visualizer Recipe...**, active-view context                                                            | [AI context and view recipes](../extensions/nuke-visualizer/docs/user/ai-and-recipes.md)           |
| Documentation   | Help → **Documentation**, docs-aware chat answers with page citations                                                                                   | [Documentation help](../extensions/nuke-docs/docs/user/docs-help.md)                               |
| Nuke Tools      | **NukeAI** and **Diagnostics** sections with actions for every installed domain                                                                         | [NukeAI actions](../extensions/nuke-ai/docs/user/actions.md)                                       |

Every domain action checks its prerequisite first. If no CAD document, OpenMC project, FESTIM case, OpenFOAM case, run, or statepoint is active, the action names what is missing instead of starting a model request.

## Active context

NukeAI reads the active surface instead of being told about it. The shared context carries the active extension, document path and dirty state, tab, focused domain path, selection, run state, and validation counts. `#nukeContext` renders the same snapshot into a request; missing values appear as `none`, and paths outside the workspace are redacted.

Context is bounded and read-only. It never includes tessellation arrays, matrices, statepoint contents, or file bodies. See [Context and Resources](../extensions/nuke-ai/docs/dev/context-and-resources.md) for the field list and limits.

## Review, confirmation, and undo

A model edit follows one path:

1. **Preview.** A read-only capability validates the request against the current state, builds a before/after diff, and stores a short-lived proposal. An OpenMC setup plan groups settings, sources, materials, and tallies into one plan with one section per scope. Nothing is written.
2. **Review.** A pending preview appears in the domain's review surface when one exists: **CAD Edit Review** for CAD edits, **AI review** for OpenMC previews and plans, and **NukeAI changes** for FESTIM finding fixes. Otherwise the chat result card carries the same diff, grouped state-path rows, validation transition, provenance, warnings, and findings.
3. **Apply.** **Apply** opens one explicit confirmation. The confirmation and the apply read the same proposal; a stale or expired preview is rejected instead of being reapplied.
4. **Undo.** A successful apply returns a session-scoped token. **Undo** restores only the paths the proposal changed and is disabled when the token expired, was already used, or the state changed again.

A grouped plan applies its steps in order. If a step fails, completed steps are rolled back in reverse and the result reports whether rollback was complete, partial, or failed. A plan-level **Undo** appears only after every step succeeds. Undo is in memory for the current IDE session and never survives a reload.

A FESTIM run or sweep plan is reviewed the same way but is **not** a state edit. Its preview checks the environment, parallel guards, sweep values, and artifact directory without writing anything. **Apply** starts the existing Results queue only after confirmation, is not undoable, and leaves the run visible and cancellable in the Results monitor and history.

Some confirmed writes are deliberately **not undoable** because they create or export files rather than change reviewed state:

- OpenMC and FESTIM project creation
- FESTIM run and sweep plans
- Python model export
- CAD **Mesh for FESTIM** and the FESTIM CAD import

CAD → FESTIM can be run as one confirmed **Create project from CAD** action with two internal steps (mesh, then import), or as the same two actions performed separately. The one-click flow reports each step and any partial state; there is no atomic cross-extension transaction.

## Documentation-aware help

NukeAI can search and read the Markdown that ships with your build. Answers cite the exact page and heading, quote real command and control labels, and say when no page covers the question instead of inventing a workflow. The lookup is read-only: it never opens a page, changes a setting, or runs a command.

The docs widget remains the source of truth and works without NukeAI. See [Documentation Help](../extensions/nuke-docs/docs/user/docs-help.md) for browsing, search, and the AI citation rules.

## Read-only external MCP

The external MCP endpoint is opt-in, token-protected, and loopback-only. It serves at most **30 read-only tools** plus context resources and workflow prompts. Apply, execute, run, import, export, and destructive capabilities are never exposed; read-only previews can be inspected, but their apply stays in the IDE chat and never crosses MCP. See [External MCP Clients](../extensions/nuke-ai/docs/user/mcp-clients.md).

## No raw scripts or shell

The model edits typed state through capabilities. It does not author raw `model.py`, solver files, shell commands, or arbitrary documents, and tool results cannot authorize a new action. The one script surface is CAD: Linux-only, full-file Python replacement, built in a bubblewrap sandbox, reviewed in the CAD panel, and applied only from that panel with a hidden approval nonce. It has no unsandboxed fallback and is never exposed through MCP.

## Optional builds

`NUKE_EXCLUDE_EXTENSIONS=nuke-ai` builds an IDE without NukeAI. Domain dashboards, manual editing, validation, runs, and the docs widget stay available; Ask AI buttons, AI review panels, chat tools, and MCP are absent rather than disabled. Domain prompt actions also hide when their owning command is missing. See [Optionality and Security Matrix](../extensions/nuke-ai/docs/dev/optionality-matrix.md) for the build and read/write boundaries.
