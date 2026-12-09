# Runtime Evidence

Every saved OpenFOAM attempt records the runtime that actually launched its solver, so a later Results review or Continue decision can tell what produced the evidence. The record is owned by the attempt and is not changed by later preference edits.

## What an attempt records

- **Solver** and **execution mode** (`local`, `ssh`, or `slurm`).
- **Process count** frozen for that launch.
- **Toolchain** selection when one applied: the logical registered id and why it was selected (`project`, `managed`, `setting`, or an explicit `request`).
- **Observed OpenFOAM distribution and version** reported by the process that ran the case.
- **Python bridge** observations: the Python version and foamForNuclear version seen by the bridge that launched the run.

A value that was not observed stays explicitly unavailable. An older attempt that predates the record shows **Runtime history unavailable**; it still opens, compares inputs, replays logs, supports sweeps, reconnects, and downloads checkpoints.

## Continue preview

When you open Continue from a written time, the proposed launch is compared with the original attempt's runtime. The comparison lists the solver, launcher and process count, toolchain selection, OpenFOAM distribution and version, and Python bridge values. Changed values are highlighted; values the original or proposed runtime cannot supply are labelled **Unavailable** rather than guessed.

The comparison never starts a solver. The existing checkpoint review and explicit **Run continuation** action remain the only way to launch, and the original attempt keeps its recorded runtime.

## Portability

Runtime records are designed to be exported. They contain no absolute paths, hostnames, usernames, SSH aliases, credentials, or raw environment variables. Remote host configuration stays in the IDE-local remote profile. Reports and JSON evidence that include runtime fields use the same bounded projection.

## Current qualification

Local guided and custom runs record observations from the bridge that sourced the selected OpenFOAM tree. A pinned source script that fails stops the launch with an `openfoam.source-script-failed` finding; it never falls through to an ambient OpenFOAM installation and records it as the pinned one.

Remote attempts use a fixture-qualified transport in the test suite. Live SSH and Slurm qualification against a configured target is not part of this increment, so treat remote runtime evidence as recorded but not yet qualified end to end.
