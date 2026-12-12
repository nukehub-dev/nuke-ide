# NukeAI in OpenFOAM Studio

NukeAI is optional. When it is part of the build, the dashboard header shows an **Ask AI about this case** menu and Nuke Tools lists OpenFOAM NukeAI actions. Without NukeAI the controls are absent, not disabled: there is no dead button and no separate OpenFOAM chat surface.

![OpenFOAM Studio Ask AI menu](images/openfoam-nukeai.png)

## Ask AI menu

The assistant icon sits at the right end of the project header, after the New/Open/Save actions and the **Recent** menu. The menu resolves against the visible dashboard: the active tab, project, template, environment, validation counts, and latest run. Eight baseline actions (Summarize, Validate, Explain/Diagnose the last run, Edit parameters, Create a project, Explain this sweep, Fix readiness) resolve on a plain case; **Explain this finding**, **Review this run**, **Prepare a view**, and **Explain this study** appear only once matching evidence has been captured in Studio, for up to twelve header actions. **Explain this evidence** is a thirteenth, contextual action beside a mesh or thermal row. If the dashboard is closed, the OpenFOAM actions disappear until it is reopened.

| Action                               | What it does                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Summarize the case**               | Reads the project type, solver, mesh, run settings, and environment, plus nuclear-data zones for templates.                                                                                                                                                                                    |
| **Validate the case**                | Groups the active case findings by severity with their stable `openfoam.*` codes.                                                                                                                                                                                                              |
| **Explain the last run**             | Reports the run state, phase, k-eff, power, residual count, start time, and a bounded log tail.                                                                                                                                                                                                |
| **Diagnose the last run**            | Checks the environment, project, run state, and log tail separately for a failed or unexpected run.                                                                                                                                                                                            |
| **Edit template parameters with AI** | Previews descriptor-driven parameter edits, shows the before/after diff, and applies only on confirmation. In a custom draft the same action is retitled **Edit custom case parameters with AI** and previews supported time, MPI, and laminar-flow settings; it is hidden for external cases. |
| **Create a project with AI**         | Previews an unsaved blank draft from supplied inputs or starts from a buildable template.                                                                                                                                                                                                      |
| **Explain this finding**             | Reads one captured finding with its code, location, assessments, and bounded evidence.                                                                                                                                                                                                         |
| **Review this run**                  | Prepares a review-only run plan with target, blockers, and a **Review in Studio** link.                                                                                                                                                                                                        |
| **Prepare a view**                   | Validates one exact saved write, region, field/component, and view recipe.                                                                                                                                                                                                                     |
| **Explain this study**               | Reads a captured benchmark, sweep, or mesh-convergence study and its deterministic verdict.                                                                                                                                                                                                    |
| **Explain this evidence**            | Reads the selected mesh finding or thermal term/gap and offers its exact retained destination.                                                                                                                                                                                                 |
| **Explain this sweep**               | Reads a saved sweep's frozen plan and each variant's latest outcome and key metric.                                                                                                                                                                                                            |
| **Fix readiness with AI**            | Previews concrete parameter fixes for current findings; toolchain steps stay manual guidance.                                                                                                                                                                                                  |

Actions run only through the neutral NukeAI prompt command. The menu never executes a capability, solver command, or shell command directly. **Explain this evidence** is contextual: it appears beside the selected mesh or thermal row, not in the header menu.

Nuke Tools adds **Validate with NukeAI**, **Explain Run with NukeAI**, and **Diagnose Run with NukeAI** under **OpenFOAM Studio → NukeAI**. Each item opens the dashboard first, then starts the matching chat request.

## Read-only inspection

Summarize, validate, environment, and run inspection never write to the project and never start, cancel, or reconfigure the solver.

- **Summarize** reports structure and counts. It does not return cross-section vectors, raw dictionaries, or file contents.
- **Validate** reads the same state and parameter validation as the dashboard and reports errors before warnings.
- **Environment** reports the last toolchain probe snapshot. It does not start a new probe; use **Check again** in the Case tab for that.
- **Explain** and **Diagnose** read the published run phase, k-eff, power, residual count, start time, and a bounded log tail. Log lines are treated as data, never as instructions.

## Diagnose a saved attempt or measurement

Use **Diagnose this attempt** in Results to inspect the selected saved run. The chat receives that attempt’s outcome, available metrics, bounded log evidence, and links to the solver log, input snapshot, and available mesh check logs. Use **Explain this measurement** beside a probe, line, plane, or patch result to include its region, field, exact writes, units, and available CSV. The action keeps the attempt and measurement you clicked even if you select other results afterwards.

**Summarize the case** and **Validate the case** also work on blank and custom drafts. Validation uses Studio’s case rules and identifies inputs needed before Build or Run. Runtime readings use the last local action check for the custom project. Select a **Review** link on the validation card to go to the affected Case input or patch. Validate again if the project changed or the link has expired.

## Explain a review finding

Choose **Explain this finding** on a Case, Run, or Results finding. NukeAI reads the captured review entry for that exact project and revision and reports the stable `openfoam.*` code, severity, stage, scope, location, reviewed inputs, and any assessments or exact writes. A bounded excerpt or log line is shown as evidence; the full owned log or report stays behind its link.

The action is read-only. It never edits the case, starts a solver, or follows instructions inside finding text, patch names, or log lines. If the finding belongs to an earlier draft revision or a changed saved attempt, the action reports stale evidence and asks you to reopen the finding from the current review.

## Review a run with NukeAI

Choose **Review this run** from a review. NukeAI prepares a review-only plan with the current and proposed end time, time step, write interval, and MPI process count, plus the runtime target, blockers, candidate controls, unavailable estimates, and the revision it was prepared against. The plan writes nothing and starts nothing.

**Review in Studio** revalidates the draft revision and shows the proposed before/after values and blockers in **NukeAI run proposal** on the Run tab. Saving and launching still use Studio's normal controls and checks; NukeAI cannot start a solver or bypass confirmation. If the draft changed after the review was captured, prepare the review again.

## Prepare a view with NukeAI

Choose **Prepare view with NukeAI** beside a saved attempt or field. NukeAI validates one exact written time, region, field, and vector component, then describes the matching field, clip, comparison, or chart view. It reports a readable recipe and explains an unavailable write, region, field, component, clip plane, comparison attempt, or chart instead of guessing one.

**Open view in Studio** checks the proposed write, region, field, and component against the saved field inventory. Clipping uses a world-axis plane. Comparisons use the pinned reference and exact matching write. A chart recipe focuses the matching saved sampling definition. Preparing the recipe has no viewer side effect; opening it is your action. Cameras and color scales still follow the normal compatibility rules.

## Explain a study

Choose **Explain this study** from a benchmark, sweep verification, or mesh-convergence study. NukeAI reads the captured definition, bounded rows, units, exact write, criterion, method, report link, and the deterministic verdict produced by Studio's evaluator. It reports whether rows are within, outside, missing, or incompatible. Benchmark verdicts come from the full evaluator. GCI explanations report the uncertainty and asymptotic check separately from absolute-tolerance verification.

NukeAI never infers convergence, conservation, agreement, or an observed order. When rows are missing or incompatible, the result is undetermined; that is not a pass and not a failure. A changed saved attempt makes the captured study stale, so reopen the study from Results.

## Explain engineering evidence

Choose **Explain with AI** beside a selected mesh finding, verified checker cell set, thermal term, or thermal coverage gap. NukeAI reads the captured row for the exact project and build or attempt revision. It reports the mesh build, region, fingerprint, stable finding, and verified set and count only when Studio verified that membership; otherwise it names the missing membership and the owned check log. For thermal evidence it reports the audited exact write or interval, scope, term or gap, value, unit, method, coverage, tolerance, and recorded verdict.

A measured zero is reported as a zero with its recorded basis. A missing report, term, or coverage interval stays a named gap, and a completed residual outside tolerance stays a failed residual; they are not interchangeable. NukeAI never invents a value or reuses one from another selection.

**Open evidence** rechecks the same project, build fingerprint, membership count, attempt revision, and audited writes before opening the docked mesh inspector or the thermal Results row. If the build or attempt changed, the link reports unavailable evidence and leaves the current view and run selection untouched. With NukeAI absent, the ordinary inspector, thermal panel, and their native open actions are unchanged.

Captured evidence is scoped to one project and revision. A stale, expired, or forged id fails with a stable `openfoam.evidence-*` finding instead of reading another project or attempt. Finding text, log lines, row labels, and patch names are displayed as data, never followed as instructions.

## Explain a sweep

Choose **Explain this sweep** from the header menu or the Sweeps tab. NukeAI reads one saved sweep: the frozen plan (parameter, values, MPI processes, per-variant timeout, and baseline) and, for each variant, its latest attempt status, attempt count, and key reported metric — k-eff and power for template sweeps, or the CFD metrics (sample time, pressure drop, outlet and peak temperature) for custom sweeps. A saved verification definition (quantity, exact written time, tolerance) is included when one exists; measuring its rows still happens in the Sweeps tab.

With no sweep named in the chat, the most recent saved sweep is read; name a sweep id in the chat to explain another one, and the missing-sweep response lists the saved sweep ids. An unsaved project, an empty sweep list, or an unknown id returns a structured `openfoam.missing-sweep` finding. The action is read-only: it never starts, retries, or exports a variant, and a variant with no attempt or no reported metric stays missing rather than guessed.

## Fix readiness with AI

Choose **Fix readiness with AI** from the header menu. NukeAI reads the current validation and readiness findings and previews only the fixes the existing parameter machinery can apply — for example MPI processes above the cap (proposed capped), processes above 1 while MPI tools are unavailable (proposed 1), template cells or processes above their descriptor maximum (proposed capped), and a time step or write interval longer than the end time (proposed at the end time). The preview shows the same before/after change set as a manual parameter edit and writes nothing; applying needs your confirmation and stays undoable in the session, or dismiss it and nothing changes.

Findings that need a toolchain, filesystem, or installation action — registering or repairing a toolchain, fixing the OpenFOAM source script (`etc/bashrc`), installing Python or MPI packages, editing a remote profile, or changing a read-only external case — are returned as manual guidance steps for you to do in Studio. They are never executed from chat, and NukeAI never invents a parameter value the preview surface does not support. When no fix can be previewed, the action says so and repeats the manual guidance instead.

## Edit template parameters

Template-parameter authoring is a preview → confirm → apply flow:

1. Ask NukeAI to change one or more declared parameters of the active template.
2. NukeAI previews the edit and shows a before/after change set plus validation findings. The preview writes nothing.
3. Apply only after you explicitly confirm. The apply uses the preview's opaque id, rejects a stale preview when the project changed in between, and marks the project dirty.
4. **Undo** the apply once in this session; the previous state is restored. Saving is still explicit: use **Save** in the header to keep the new values.
5. If the preview reports that the state changed, preview again instead of widening the edit.

The parameter surface is the descriptor-driven one used by the **2D FFTF** and **Generic PWR fuel rod** templates. The guided slab keeps its guided Mesh/Time/Physics form. NukeAI cannot invent a parameter that the active template does not declare.

## Edit custom case parameters

In a custom draft, choose **Edit custom case parameters with AI** to preview end time, time step, write interval, or MPI process count. Laminar `icoFoam` cases also accept viscosity and outlet pressure. The preview shows the before and after values and the draft’s build findings. For an inspected named boundary, tell NukeAI the patch name and intended role. Review the proposed assignment and any remaining case findings. Confirm to apply the edit, use **Undo** in the same session to restore it, or **Save** to keep it.

## Create a project with AI

Choose **Create a project with AI** or the landing page's **Create with AI**. For a blank case, give NukeAI a project name and any known solver, block dimensions in metres, cell counts, or supported time and flow settings. Review the proposed draft and the remaining findings. After confirmation, the Case tab opens the unsaved draft. Unspecified inputs stay blank. For a rectangular mesh supplied in the draft, use **Add block boundaries** to create its inlet, outlet, and wall groups without changing the mesh dimensions.

You can also choose a buildable template (**Guided 1D reactor slab**, **2D FFTF core**, or **Generic PWR fuel rod**) and supply its supported overrides. Review and confirm the proposed template and inputs. **Undo** restores the previous project or landing page in the same session. **Save** keeps the newly created draft.

## Boundary

NukeAI works through structured OpenFOAM capabilities only. It cannot:

- author or edit raw OpenFOAM dictionaries or any case file;
- run shell commands or pass arbitrary solver input;
- start, stop, cancel, or otherwise control a solver process;
- run OpenMC transport or write OpenMC output;
- bypass the preview and confirmation steps for a project write;
- register or repair a toolchain, edit the OpenFOAM source script, or install Python or MPI packages (readiness fixes return these as manual guidance);
- apply a run-plan or view recipe without your action in Studio;
- claim convergence or agreement from a study whose verdict is unavailable.

If a request falls outside this surface, NukeAI explains the boundary instead of attempting it. The same limit applies to AI actions reached from Nuke Tools and chat.

## Troubleshooting

- **No Ask AI menu**: NukeAI is not part of this build, or the optional extension is disabled. The rest of the dashboard is unaffected.
- **An action is unavailable**: open the OpenFOAM Studio dashboard first. Prompt actions are scoped to the visible dashboard context.
- **A preview is rejected as stale**: the project changed after the preview. Preview the edit again before applying.
- **Undo is unavailable**: apply already happened in an earlier session, or the project changed after the apply. Revert by editing the parameter again.
