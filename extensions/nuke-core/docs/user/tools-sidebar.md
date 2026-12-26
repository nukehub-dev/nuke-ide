# Nuke Tools Sidebar

**Nuke Tools** brings together commands contributed by the extensions in your NukeIDE build. Click the tools icon in the left activity bar, or run **Nuke: Focus Tools Sidebar** from the Command Palette.

![Nuke Tools Launcher showing active OpenMC Studio shortcuts, pinned commands, and category tiles](images/tools-sidebar.png)

## Browse and pin commands

The sidebar opens in **Launcher**. Choose a tile such as **CAD** or **OpenMC Studio** to browse its commands, then select **All tools** to return. The tiles switch to one column in a narrow sidebar.

When a supported CAD, OpenMC Studio, or FESTIM Studio tab is selected in the editor, **Active workbench** shows shortcuts for that tab and its current model or project. For example, an empty OpenMC Studio dashboard offers **Open Project...** and **New Project**. After you create or open a project, it offers **Simulation Dashboard** and **Validate Model**.

A selected saved Python file offers **Run Python File**, **Run Selection** and **Lint Python Document** in **Active workbench**. A selected notebook (Classic or Workbench) offers **Choose Notebook Environment**, **Insert Analysis** when registered analysis recipes are available, and **Toggle Notebook Outline**. Shortcuts follow the selected main-area editor even when keyboard focus moves to the sidebar; a previously focused tab or a split editor with the same filename is never substituted.

Use the pin beside a command to keep it under **Pinned** on the launcher home. Click the pin again to remove the shortcut. On first use, Launcher includes **Ask About Active Context** and **Open Visualizer** when their extensions are installed.

To browse with a single-column accordion, open the layout button at the top right of the Nuke Tools header and choose **Compact list**. Open a category or subcategory to see its commands. The sidebar remembers your layout, pins, and expanded sections in Compact list.

## Search and run commands

Type in **Search Nuke tools** to search across all installed categories in either layout. Results show the full category path for each command. Command-name matches come first, followed by matches in descriptions, keywords, or category names.

- Click a command, or focus it and press **Enter** or **Space**.
- From the search box, press **Enter** to run the first available result. Use **↑** and **↓** to move through available results.
- Press **Esc** in the search box or a result to clear the search and return to browsing.

Commands that require a project or other context appear dimmed until their prerequisites are met. Search results show why an unavailable command cannot run. For example, search **Ruff** for **Format Python Document** and **Lint Python Document**, **pytest** for **Discover Python Tests** and **Run Python Tests**, and **Insert Analysis** for reviewed notebook analysis recipes. Python file actions require a selected standalone Python editor, and pytest actions require an open workspace folder.
