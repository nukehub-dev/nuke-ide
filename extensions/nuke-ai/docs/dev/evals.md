# No-Model Evals

`nuke-ai` ships a deterministic evaluation harness for the capability, prompt-action, plan, and
optionality boundaries. Every case runs without a model provider, network access, Theia boot, or
real waits; expiry cases use fake timers. A live provider is never part of CI.

## Harness

The reusable fakes live in `src/browser/eval/nuke-ai-eval-harness.ts`. Production code must not
import that module.

| Export                              | Purpose                                                                                                                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createNukeAiEvalHarness()`         | One harness with a fake capability registry, context service, undo service, bounded change history, real `NukePlanServiceImpl`, prompt-action registry, command registry, action service, and undo recorder. |
| `EvalCapabilityRegistry`            | Records every invocation and filters `getEnabled` through each capability's `when`. `invokedIds()`, `invocationCount(id)`, and `resetInvocations()` expose the call log.                                     |
| `capabilities.read(id, options)`    | Read capability with optional data/message, confirmation flag, and `when`.                                                                                                                                   |
| `capabilities.preview(id, options)` | Read preview capability returning a `changeSet` with a proposal id, changes, warnings, and optional apply capability.                                                                                        |
| `capabilities.write(id, options)`   | Write, execute, or destructive capability. Successful invocations register an in-memory undo entry; `failWith`, `withUndo: false`, and `undoFails` cover failure paths.                                      |
| `EvalCapabilityContextService`      | Mutable `NukeCapabilityContext` snapshot with `setContext` and `updateContext`.                                                                                                                              |
| `EvalPromptActionRegistry`          | Validated prompt-action registry with `ready`/`onDidChange`; invalid or duplicate fixtures fail the test instead of being skipped.                                                                           |
| `EvalCommandRegistry`               | Minimal command bridge with `getCommand` and `executeCommand`, used by the real `NukeAiCommandContribution`.                                                                                                 |
| `resolveEvalPromptActions(options)` | Reference resolver for the domain contract: no `nuke.ai.askWithPrompt` command means no actions, then filter by domain, context, enabled read capabilities, and a resolvable prompt.                         |
| `createEvalContext()`               | FESTIM-shaped active extension, document, tab, path, selection, run state, validation, and workspace root.                                                                                                   |
| `createEvalPromptAction()`          | Valid prompt-action fixture.                                                                                                                                                                                 |

The harness uses the real `NukePlanServiceImpl`, `NukeUndoServiceImpl`, and
`NukeChangeHistoryImpl` from `nuke-core`, so plan ordering, rollback, confirmation, and undo are
the shipped behavior rather than a second implementation.

## Cases

| File                              | Covers                                                                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt-actions.eval.test.ts`     | Missing context, missing capability, read preflight success/not-ready, write/execute/destructive and confirmation-gated refusal before invoke, no-command hiding, command registration, and generic bridge forwarding.                    |
| `plan-workflow.eval.test.ts`      | Read-only previews, write/execute/destructive preview rejection, read-only apply rejection, confirmation, stale and expired context, reverse rollback, partial rollback, plan-level undo order, and duplicate proposals.                  |
| `catalog-invariants.eval.test.ts` | Unique ids/tool names, sanitized tool names, prompt line budget and headroom, diagnostics prompt coverage, MCP read-only allowlist and cap, apply/execute absence from MCP, required prompt headings, heading snapshot, and skill bounds. |
| `optionality.eval.test.ts`        | Required/domain extension import scan, declarative prompt actions, command-availability checks, shared component import scan, Ask AI rendering without a host action, and MCP read/write boundary.                                        |

## Rules

- Never add a live provider, API key, network call, sleep, or Theia application boot to these
  tests. The fake chat service records requests; it does not send them.
- Do not mutate product state to make a case pass. If a case exposes a product gap, report it in
  `docs/dev/optionality-matrix.md` and leave the assertion honest.
- Keep static scans on `src/` only. Generated `lib/`, fixture names, and preview paths such as
  `.nuke-ai-preview-*` are not imports.
- A later catalog or skill change updates the heading snapshot intentionally. The 251-line prompt
  budget is an upper bound and the eval requires at least four lines of headroom; the rendered prompt
  is 245 lines (six lines of headroom), so new prompt text must remove equivalent lines. The external
  MCP cap is 50 tools (44 allowlisted + 6 headroom) and must stay at or above the read-only allowlist length.

## Adding a case

1. Build the harness with `createNukeAiEvalHarness()` and override only the context the case needs.
2. Register the smallest capability set with `harness.capabilities.read/preview/write`.
3. Drive the real product path (`NukeAiActionService`, `NukePlanService`, `NukeAiCommandContribution`)
   instead of re-implementing the assertion logic.
4. Assert invocation counts for every write/execute/destructive capability that must stay at zero.
5. Run `npx vitest run extensions/nuke-ai/src/browser/eval` and then the full nuke-ai folder.

A manual live-model run is allowed only outside CI and must not be added to the automated suite.

## Live-model smoke

`tests/ui/nuke-ai-live-model.spec.ts` is the opt-in provider check. It sends one real request,
selects the configured model, allows the read-only `nuke_festim_summarizeCase` tool, and verifies
that the result reaches the chat. It skips unless explicitly enabled:

```bash
NUKE_AI_LIVE_MODEL=1 npx playwright test tests/ui/nuke-ai-live-model.spec.ts --workers=1
```

The model label defaults to `DeepSeek`; override it with `NUKE_AI_LIVE_MODEL_NAME`. The provider
and key are configured in AI Settings, never in the test. This spec is not part of `yarn test:ui`
or CI and does not run without a provider.

Chat session naming shares the Nuke agents' model fallback (`NukeChatSessionNamingAgent`): when Theia's own
selection finds no model for naming, it uses the session's model override, then the serving model, then the
sibling-pinned / first-ready fallback, so the historical
`Failed to generate chat session name ... No language model found for chat session naming` log should not appear
while any ready model exists. The live smoke still ignores only that legacy log (when it does appear) and the
expected teardown `transport close`.
