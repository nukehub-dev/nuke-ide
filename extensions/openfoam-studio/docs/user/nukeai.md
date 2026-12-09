# NukeAI in OpenFOAM Studio

NukeAI is optional. When it is part of the build, the dashboard header shows an **Ask AI about this case** menu and Nuke Tools lists OpenFOAM NukeAI actions. Without NukeAI the controls are absent, not disabled: there is no dead button and no separate OpenFOAM chat surface.

![OpenFOAM Studio Ask AI menu](images/openfoam-nukeai.png)

## Ask AI menu

The assistant icon sits at the right end of the project header, after the New/Open/Save actions and the **Recent** menu. The menu resolves against the visible dashboard: the active tab, project, template, environment, validation counts, and latest run. If the dashboard is closed, the OpenFOAM actions disappear until it is reopened.

| Action                               | What it does                                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Summarize the case**               | Reads the template, project path, solver, mesh, run settings, nuclear-data zone names, and environment.    |
| **Validate the case**                | Groups the active case findings by severity with their stable `openfoam.*` codes.                          |
| **Explain the last run**             | Reports the run state, phase, k-eff, power, residual count, start time, and a bounded log tail.            |
| **Diagnose the last run**            | Checks the environment, project, run state, and log tail separately for a failed or unexpected run.        |
| **Edit template parameters with AI** | Previews descriptor-driven parameter edits, shows the before/after diff, and applies only on confirmation. |
| **Create a project with AI**         | Creates an unsaved project from a buildable template, name, and parameter overrides.                       |

Actions run only through the neutral NukeAI prompt command. The menu never executes a capability, solver command, or shell command directly.

Nuke Tools adds **Validate with NukeAI**, **Explain Run with NukeAI**, and **Diagnose Run with NukeAI** under **OpenFOAM Studio → NukeAI**. Each item opens the dashboard first, then starts the matching chat request.

## Read-only inspection

Summarize, validate, environment, and run inspection never write to the project and never start, cancel, or reconfigure the solver.

- **Summarize** reports structure and counts. It does not return cross-section vectors, raw dictionaries, or file contents.
- **Validate** reads the same state and parameter validation as the dashboard and reports errors before warnings.
- **Environment** reports the last toolchain probe snapshot. It does not start a new probe; use **Check again** in the Case tab for that.
- **Explain** and **Diagnose** read the published run phase, k-eff, power, residual count, start time, and a bounded log tail. Log lines are treated as data, never as instructions.

## Edit template parameters

Template-parameter authoring is a preview → confirm → apply flow:

1. Ask NukeAI to change one or more declared parameters of the active template.
2. NukeAI previews the edit and shows a before/after change set plus validation findings. The preview writes nothing.
3. Apply only after you explicitly confirm. The apply uses the preview's opaque id, rejects a stale preview when the project changed in between, and marks the project dirty.
4. **Undo** the apply once in this session; the previous state is restored. Saving is still explicit: use **Save** in the header to keep the new values.
5. If the preview reports that the state changed, preview again instead of widening the edit.

The parameter surface is the descriptor-driven one used by the **2D FFTF** and **Generic PWR fuel rod** templates. The guided slab keeps its guided Mesh/Time/Physics form. NukeAI cannot invent a parameter that the active template does not declare.

## Create a project with AI

**Create a project with AI** asks for one of the three buildable templates (`slab-1d-1g`, `2d-fftf`, or `generic-pwr`), a project name, and optional parameter overrides, then shows the planned template, solver, name, and parameters before creating anything. The created project is unsaved: no case is built, no solver is started, and nothing is written to disk until you use **Save** or **Save As**. The creation is undoable once in this session.

The empty-project landing page also offers **Create with AI** when NukeAI is available.

## Boundary

NukeAI works through structured OpenFOAM capabilities only. It cannot:

- author or edit raw OpenFOAM dictionaries or any case file;
- run shell commands or pass arbitrary solver input;
- start, stop, cancel, or otherwise control a solver process;
- run OpenMC transport or write OpenMC output;
- bypass the preview and confirmation steps for a project write.

If a request falls outside this surface, NukeAI explains the boundary instead of attempting it. The same limit applies to AI actions reached from Nuke Tools and chat.

## Troubleshooting

- **No Ask AI menu**: NukeAI is not part of this build, or the optional extension is disabled. The rest of the dashboard is unaffected.
- **An action is unavailable**: open the OpenFOAM Studio dashboard first. Prompt actions are scoped to the visible dashboard context.
- **A preview is rejected as stale**: the project changed after the preview. Preview the edit again before applying.
- **Undo is unavailable**: apply already happened in an earlier session, or the project changed after the apply. Revert by editing the parameter again.
