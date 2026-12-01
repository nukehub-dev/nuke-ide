# AI Learning Actions

`nuke-docs` contributes declarative learning actions to nuke-core's neutral prompt-action registry. The chat actions ask
the model to answer from the in-IDE documentation, cite the exact page and heading, and avoid inventing UI labels. The
guide action opens the documentation widget. Nothing in this module calls a model, writes a file, runs a shell command, or
executes a capability.

The shared prompt-action contract lives in
[`nuke-core/docs/dev/prompt-actions.md`](../../../nuke-core/docs/dev/prompt-actions.md).

## Read-only documentation tools

| Capability         | Input                               | Returns                                                |
| ------------------ | ----------------------------------- | ------------------------------------------------------ |
| `nuke.docs.search` | `query`, optional `domain`, `limit` | up to 20 ranked pages with title, path, snippet, score |
| `nuke.docs.read`   | `path`, optional `section`          | bounded Markdown, title, headings, truncation state    |

Both are `risk: 'read'`. The chat tool names follow the catalog convention: `nuke_docs_search` and `nuke_docs_read`.
The [capability catalog](../../../nuke-ai/docs/dev/adding-a-capability.md) lists both entries for chat, the Nuke
Diagnostics agent, and the external MCP read-only allowlist. The catalog remains the single source of truth for tool
names, chat exposure, diagnostics, and MCP; do not add a private tool list to `nuke-docs`.

## Actions

| Action                 | Group   | Behavior                                                                                             |
| ---------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `nuke.docs.explainTab` | Explain | Explains the active tab from its docs page, covering purpose, controls, and limits with citations.   |
| `nuke.docs.example`    | Learn   | Finds a getting-started, template, or tutorial example and repeats the documented steps and labels.  |
| `nuke.docs.nextSteps`  | Learn   | Combines the current document, validation, and run state with docs guidance for at most three steps. |
| `nuke.docs.searchDocs` | Learn   | Lists the most relevant documentation pages with their routes and a one-line summary.                |
| `nuke.docs.openGuide`  | Learn   | Command action for the existing `nuke.docs.open` command; it does not start a chat.                  |

The four chat actions carry no `capability` or `command` target. `nuke.docs.openGuide` names only `nuke.docs.open`; the
neutral registry does not execute commands, so a host that renders the action executes the command itself. There is no
local command executor in this extension.

Every prompt includes:

- the active extension, tab, focused path, and a known docs page when one maps;
- a request to search and read the page before answering;
- a citation rule (exact docs path plus heading);
- a no-invention rule for button labels, menu names, commands, settings, and workflows;
- a read-only rule and the untrusted-content rule for documentation text, labels, paths, and user content.

`nuke.docs.nextSteps` also states the current run state, validation counts, active document, and FESTIM case presence
when the context publishes them. It marks any step that would change a case or document, install packages, start a run,
save, export, or delete as confirmation-gated, and performs none of them.

## Domain and tab mapping

`resolveDocsPromptTarget` is a pure helper over `activeExtension`, `activeTab`, and `activePath`. It normalizes ids to
lowercase, maps a known tab to its page and optional heading, and falls back to the domain page for an unknown tab.

| Active extension  | Docs root          | Default page                     | Known tabs                                                                    |
| ----------------- | ------------------ | -------------------------------- | ----------------------------------------------------------------------------- |
| `festim-studio`   | `/festim-studio`   | `/festim-studio/user/index.md`   | dashboard tabs map to `simulation-dashboard.md` headings                      |
| `openmc-studio`   | `/openmc-studio`   | `/openmc-studio/user/index.md`   | dashboard, CSG, and DAGMC tabs map to `simulation-dashboard.md`/`geometry.md` |
| `nuke-cad`        | `/nuke-cad`        | `/nuke-cad/user/gui-modeler.md`  | viewport, feature tree, outline, FEM, and OpenFOAM surfaces                   |
| `nuke-visualizer` | `/nuke-visualizer` | `/nuke-visualizer/user/index.md` | base, statepoint, tally, material, geometry, depletion, nuclear-data viewers  |
| other/product     | `/product`         | `/product/index.md`              | no tab mapping                                                                |

Rules:

- A docs route already published in `activePath` wins while `activeExtension` is `nuke-docs` or absent. The route must
  start with a known docs root and end in `.md`.
- Dynamic widget ids such as `openmc-statepoint-viewer-widget:statepoint.h5` match their widget prefix.
- An unknown extension, an unknown tab, or a missing extension uses the domain page or `/product`; the prompt then asks
  the model to search instead of guessing a page or label.
- Add a mapping only for a page and heading that ship in `docs/user/`. The mapping never invents UI labels.

## Resolver

`resolveDocsPromptActions({ registry, context, commands })` returns the actions a host may render:

- It returns `[]` when both `nuke.ai.askWithPrompt` and `nuke.docs.open` are missing.
- Chat actions require `nuke.ai.askWithPrompt`; `nuke.docs.openGuide` requires `nuke.docs.open`.
- Actions from other domains and actions whose `requiredContext` is unsatisfied are dropped.
- A chat action is dropped when its prompt does not resolve to non-empty text.
- `requiredCapabilities` stays declarative metadata for the AI bridge. The resolver does not invoke a capability, and the
  bridge must only preflight read capabilities. The docs capabilities are read-only.
- A throwing command lookup is treated as an absent command.

The resolver is ready for a future host menu. This extension does not embed the actions in a widget, toolbar, or chat
panel; a host can render them with the shared `NukeAskAiMenu` and execute `nuke.docs.open` for the guide action.

## Tests

`src/browser/capabilities/docs-prompt-actions.test.ts` covers the registry contribution, id/title/prompt bounds, every
domain and tab mapping, the product fallback, required-context filtering, the missing-command hidden states, prompt
contents, the read-only target rule, and the absence of `nuke-ai` or `@theia/ai-*` imports.
