# Notebooks

NukeIDE opens and edits standard Jupyter notebooks (`.ipynb`, nbformat 4) with the built-in **Jupyter Notebook** editor. Nuke Notebook adds local Python execution on an explicit environment target.

## Create, open and save

- **New Jupyter Notebook** is available in the command palette, the File menu and Nuke Tools as one action. It opens an untitled standard nbformat 4.5 notebook with a portable Python kernelspec hint, one empty code cell and no kernel process. Creating a notebook never writes a workspace file or replaces an existing file.
- **Save As** adds or collapses `.ipynb` suffixes to one canonical extension and always asks before replacing an existing file, including an extra in-app confirmation for any existing destination in the desktop app. It records a strong destination identity before asking, stages writes privately, and publishes only if the destination is still unchanged. If another writer creates or replaces the destination before or during the save — even with the same byte size and timestamp — the other file is kept byte-for-byte, Save As asks again, and you can choose another name or Cancel. A folder or other non-file occupying the destination stays at its original path, and restoring a raced-in symlink never overwrites a new file at that path. A failed staged write never deletes another writer's file. If final publication or restoration conflicts with a concurrent file, or another program writes the previous file through an already-open handle, those newer bytes are kept as a nearby `<name>.recovered-….ipynb` copy with a complete filename in the notification; long Unicode and mixed emoji names are shortened safely so the recovery copy remains visible with its complete filename in the notification.
- Opening an existing notebook shows its saved outputs before any kernel starts. Missing Python support still allows reading and editing saved content.
- Saving uses the existing notebook serializer. A failed write leaves the notebook dirty and retryable. If you edit, delete/insert cells, run cells that add output, or close the notebook while Save As is still writing, your newer source stays open and usable; a saved snapshot may remain on disk and a notification names its path. If reopening the saved file fails, the source notebook stays unchanged. Unsaved notebooks ask for a destination before code runs so the session has a working directory.
- Cell IDs, cell/raw/Markdown metadata, attachments, ordered outputs, execution counts (including `null`) and unknown MIME bundles are preserved. Duplicated cells receive unique IDs. Opening or duplicating a cell never auto-runs it.

## Select an environment

**Select Kernel** or **Nuke Notebook: Choose Notebook Environment** lists the workspace target, the previous choice for this notebook and other Python environments without duplicate entries. Each row shows the environment name, Python version, provider, path when names collide and notebook readiness:

- **Checking** — readiness is being probed asynchronously.
- **Notebook ready** — `ipykernel` and `jupyter_client` are available in the target.
- **Install notebook support** — required runtime packages are missing or below the supported line; you can preview and explicitly install them into that exact target.
- **Unsupported version** — the target Python is older than 3.9.
- **Unavailable** — the interpreter or environment disappeared or changed revision.

Selecting an environment for a notebook changes the notebook target only; it does not change the workspace default. **Nuke Notebook: Use Workspace Environment** offers to switch a running notebook to the workspace environment. The workspace interpreter is suggested for new notebooks; a running notebook remains pinned to its live target. No dependency is installed automatically.

## Run cells and sessions

- **Run All**, the cell Run button and the standard `Shift+Enter`, `Ctrl+Enter` and `Alt+Enter` shortcuts use one explicit execution path. Markdown and raw cells are skipped; unsupported languages are refused rather than run as Python.
- The first execution confirms the exact target when the notebook has no confirmed selection, then starts one session per open notebook model. Split editors of the same file share it; separate files on the same target do not share variables.
- The toolbar shows the target name, state and **Interrupt**. **Nuke Notebook: Restart Notebook Kernel** asks before clearing variables and increments the session generation. **Nuke Notebook: Shutdown Notebook Session** confirms, then ends the session and removes its kernel process and runtime files.
- **Nuke Notebook: Show Notebook Sessions** lists only your live sessions with notebook name, interpreter, state and elapsed run time; it lets you focus or shut down a session.
- Closing the last view of a notebook stops its owned session after normal save prompts. A kernel exit preserves code and saved outputs and offers Restart or Select Environment; a failed cell is never replayed automatically.

## Environment changes

A running notebook stays on its live target when the workspace environment changes. **Nuke Notebook: Use Workspace Environment** offers to switch after confirmation. Switching targets explains that variables will be lost, validates the new target before disposing the old one and restores the previous binding if a pre-start check fails. If the old environment was deleted externally, the notebook shows a stale state and requires an explicit new selection.

## Common problems

- **No kernel appears**: confirm `nuke-notebook` is included in this build and run in a native plugin profile if the Microsoft Jupyter plugin is absent. Open the notebook anyway to keep editing.
- **Install notebook support fails**: check the environment is writable and that `pip`/`conda` can reach the configured channels; the notebook remains editable and no environment is substituted.
- **Execution is disabled**: workspaces must be trusted for code execution. Passive text and image output stay readable in an untrusted workspace.
- **Kernel exited**: inspect the error output, then use **Nuke Notebook: Restart Notebook Kernel** or choose another environment.
