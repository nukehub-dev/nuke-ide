# Local Research Workspace

## Purpose

Local working plans, source studies, captured media, and reference clones supporting NukeIDE
implementation decisions.

## Ownership

All files under `.research/` except this tracked contract file. Root `AGENTS.md` owns the shared
workflow; this file owns local materials. Research contents are git-ignored via the root
`.gitignore`.

## Local Contracts

- `plans/` holds proposals and implementation handoffs; scope is not accepted work until the
  owning product or task accepts it.
- `studies/` holds source audits and evidence. Separate observations, measured results,
  decisions, and untested assumptions.
- `media/` holds curated captures and design sources. `captures/` is disposable scratch for
  recording profiles, raw videos, logs, and one-off probe scripts.
- `clones/` holds optional reference checkouts. They are not packaged or built by the IDE.
- Keep accepted shared status and decisions in `docs/`, extension docs, or code. Except for this
  contract, tracked files must never depend on or link into this workspace.
- Store evidence with the plan or study that uses it; use `media/` only for standalone
  galleries, final recordings, and design sources.

## Work Guidance

- Inspect the implementation before proposing an existing capability as new work.
- Cite source paths and distinguish implemented flows from scaffolding, proposals, and
  executed verification.
- Keep the plan's baseline, dependencies, acceptance checks, and unresolved questions
  explicit.
- Update the local `README.md` index when adding a plan, study, or curated media set.

## Verification

- Confirm `git check-ignore` covers local materials and leaves this contract tracked.
- Check local links and evidence paths after moving or renaming files.
- Record executed checks separately from proposed release gates; do not describe static
  inspection as a test pass.

## Child NAD Index

- None.
