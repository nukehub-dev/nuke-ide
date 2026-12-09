# Documentation Help

The NukeIDE documentation widget serves the product guides and every installed extension's guides offline, inside the IDE. The same pages are what NukeAI reads when you ask a UI question, so the docs and the answer stay on one source.

## Open the documentation

Choose **Help → Documentation**, or run **`nuke.docs.open`** (`Documentation`) from the Command Palette. The widget opens in the main area with the navigation tree on the left and the selected page on the right.

The tree contains:

- **Product** pages from the repository's `docs/` folder, such as Getting Started, Installation, Extensions, and Architecture.
- One folder per installed extension, with its `user/` and `dev/` pages.
- Pages from extensions excluded from the current build are hidden from the tree and search. Product cross-links to those pages still resolve, so a build-specific guide never leaves a dead link.

The sidebar uses product names rather than README headings, in a stable workflow order: **NukeIDE**, **Nuke Core**, **Nuke CAD**, **OpenMC Studio**, **FESTIM Studio**, **OpenFOAM Studio**, **Nuke Visualizer**, **NukeAI**, then **Docs Extension** for this widget's own guides. Inside each extension, **User Guide** comes before **Developer Guide**. The folder for the page you open expands automatically.

## Browse and search

Select a page in the tree, or type in **Search docs...** to search page titles and opening text across the installed docs. The search field fills the sidebar width. Results show the page title and a short snippet; select a result to open the page.

The widget renders standard Markdown and resolves relative links and images, including links that cross from one extension's docs into another. Select a screenshot to open it in a full-widget preview; close it with **Escape**, the close button, or the backdrop. The preview returns focus to the screenshot you opened. The widget does not fetch anything from the network; the pages ship with the IDE.

## Ask NukeAI about the UI

When NukeAI is installed, the docs header shows **Ask AI**. Select it to ask NukeAI to explain the current page, name prerequisites and limits, and suggest grounded next steps from the same installed docs. The button is absent when NukeAI is not part of the build.

You can also ask a documentation question in chat, for example:

- "How do I compare two recorded FESTIM runs?"
- "What does the OpenMC setup plan include?"
- "Show me a worked example of a CAD mesh handoff."
- "Which page explains the visualizer's view recipes?"

NukeAI answers from the same installed docs. It searches page titles, headings, and body text, reads the closest page or section, and cites the exact page path and heading for each claim. It must not invent button labels, menu names, command ids, settings, or workflows that the page does not state. If no page covers the question, it says so and points to the closest reference instead of guessing.

The lookup is read-only. It never opens a page, changes a setting, runs a command, or applies an edit. The answer appears in chat; select the cited page in the docs widget to read it yourself.

## Limits

- Docs search and read cover the pages in this build. An excluded extension's pages stay out of search until that extension is included.
- Documentation answers describe the shipped behavior, not your project state. Load the project or case first when the question needs real values.
- External MCP clients can search and read the same docs through the read-only endpoint; see [External MCP Clients](../../../nuke-ai/docs/user/mcp-clients.md).

## Related

- [AI Workflows](../../../docs/ai-workflows.md) for the shared Ask AI, review, confirmation, and undo layer.
- [NukeAI Actions](../../../nuke-ai/docs/user/actions.md) for the sidebar, chat, and domain actions.
