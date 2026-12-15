# Optionality and Security Matrix

This page maps the optional-build and read/write boundary rows to the tests that enforce them.
The enforcement is unit and static: the eval suite does not build a full browser or Electron bundle,
start a model provider, or connect a live MCP client.

## Build rows

| Build                                     | Expected                                                | Enforced by                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full                                      | AI actions visible; chat tools registered               | `src/browser/actions/nuke-ai-commands.test.ts`, `src/browser/agent/nuke-capability-catalog.test.ts`, `src/browser/eval/prompt-actions.eval.test.ts`                                                                                                                                                                                    |
| `NUKE_EXCLUDE_EXTENSIONS=nuke-ai`         | Domains build; AI buttons hidden; no tool calls         | `src/browser/eval/optionality.eval.test.ts` (import scan), `src/browser/eval/prompt-actions.eval.test.ts` (no-command resolver), shared-control render checks, `extensions/festim-studio/src/browser/capabilities/festim-ai-review-service.test.ts`, and `extensions/nuke-visualizer/src/browser/ai/visualizer-prompt-actions.test.ts` |
| `NUKE_EXCLUDE_EXTENSIONS=nuke-cad`        | CAD actions hidden or disabled; manual fallback remains | `src/browser/actions/nuke-ai-tools-contribution.test.ts` (`visible` predicates), `optionality.eval.test.ts` import scan                                                                                                                                                                                                                |
| `NUKE_EXCLUDE_EXTENSIONS=nuke-visualizer` | Visualizer actions hidden; no broken imports            | `src/browser/actions/nuke-ai-tools-contribution.test.ts`, `optionality.eval.test.ts` import scan                                                                                                                                                                                                                                       |
| `nuke-ai` + OpenMC excluded               | OpenMC actions hidden                                   | `src/browser/actions/nuke-ai-tools-contribution.test.ts`, `optionality.eval.test.ts` import scan                                                                                                                                                                                                                                       |
| MCP enabled                               | Read/preview tools only; apply/execute absent           | `src/browser/eval/catalog-invariants.eval.test.ts`, `src/browser/eval/optionality.eval.test.ts`, `src/browser/agent/nuke-capability-catalog.test.ts`, `src/node/mcp/nuke-mcp-catalog.test.ts`                                                                                                                                          |
| Project dirty/stale                       | Apply rejected; no partial write                        | `src/browser/eval/plan-workflow.eval.test.ts` (stale/expired), `extensions/nuke-core/src/browser/capabilities/nuke-plan-service.test.ts`                                                                                                                                                                                               |

## Static scans

`src/browser/eval/optionality.eval.test.ts` reads `extensions/<name>/src/` for
`festim-studio`, `openmc-studio`, `nuke-cad`, `nuke-visualizer`, `nuke-docs`, `nuke-essentials`, and
`nuke-core`. It rejects static `nuke-ai` and `@theia/ai-*` imports, requires domain prompt-action
files to use the neutral `nuke-core` protocol, and requires every domain file that reads
`NUKE_AI_PROMPT_COMMAND` to also call `getCommand`. The scan starts at `src/` so generated `lib/`
output and fixture names such as `.nuke-ai-preview-*` cannot produce false positives.

The same file checks the shared `nuke-ask-ai` and `nuke-plan-review` components for AI imports and
renders `NukeAskAiButton`/`NukeAskAiMenu` without an action, action list, or executor to prove they
render nothing in a build without NukeAI.

## Read/write and MCP boundary

- Only catalog entries with `mcpReadOnly: true` and `risk: 'read'` are in
  `MCP_READ_ONLY_CAPABILITY_IDS`; every entry has a unique `mcpOrder`.
- Every `write`, `execute`, and `destructive` entry is absent from the allowlist and returns `false`
  from `isAllowedMcpCapability`. The eval also checks ids with apply/create/export/import/run/open
  segments.
- The capability tool bridge, plan service, and action service never turn a read preview into a
  write. The eval asserts write invocation counts stay at zero during every preview, read
  precondition, stale apply, expired apply, and duplicate-proposal path.

## Current guarantees

- **Prompt budget:** `NUKE_SYSTEM_PROMPT` renders 247 lines, is capped at 251 lines, and the eval
  requires at least four lines of headroom (four remain). New catalog entries or guidance must trim
  equivalent prompt text in the same change.
- **MCP tool cap:** the catalog allowlists exactly 44 read-only ids and `MCP_MAX_TOOLS` is 50 (44 + 6
  headroom), so the per-session catalog serves every allowlisted entry by `mcpOrder`. The eval and the
  MCP catalog test both assert that the allowlist never exceeds the cap.
- **Static import scan:** clean for all seven scanned extensions. No domain or required extension
  imports `nuke-ai` or `@theia/ai-*`.
- **Shared components:** `nuke-ask-ai.tsx`, `nuke-ask-ai-model.ts`, `nuke-plan-review.tsx`, and
  `nuke-plan-review-model.ts` have no nuke-ai or Theia AI imports.

## Opt-in full-build check

The heavy check stays opt-in:

```bash
NUKE_EXCLUDE_EXTENSIONS=nuke-ai yarn build:browser
```

Bundle-level assertions are not part of the eval suite; run this build when changing the optional
boundary. The static scan already fails fast on the source-level leak that would break the optional build.
