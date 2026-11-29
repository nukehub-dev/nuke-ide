# Prompt Actions

`nuke-core` owns the neutral contract for declarative AI prompt actions. A domain extension contributes a titled action
with an authored prompt; an optional AI bridge resolves the prompt and starts the chat. The contract has no `nuke-ai`,
CAD, FESTIM, OpenMC, or visualizer dependency.

The public types live in
[`src/common/nuke-prompt-action-protocol.ts`](https://github.com/nukehub-dev/nuke-ide/blob/main/extensions/nuke-core/src/common/nuke-prompt-action-protocol.ts)
and the registry in `src/browser/capabilities/`.

## Contract

```typescript
import { NukePromptAction } from 'nuke-core/lib/common/nuke-prompt-action-protocol';

const action: NukePromptAction = {
  id: 'nuke.festim.fixFinding',
  title: 'Fix with AI',
  description: 'Ask NukeAI to propose a scoped fix for the selected validation finding.',
  group: 'Fix',
  order: 10,
  requiredContext: ['hasFestimCase'],
  prompt: (context) => `Explain and fix the selected FESTIM finding. Selection: ${JSON.stringify(context.selection ?? [])}.`,
  displayText: 'Fix FESTIM Finding'
};
```

| Field                  | Rule                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `id`                   | `nuke.<domain>.<action>`; duplicate ids keep the first registration.                          |
| `title`                | Non-empty, at most 120 characters.                                                            |
| `description`          | Optional, at most 600 characters.                                                             |
| `icon`                 | Optional codicon or domain icon class string, at most 256 characters.                         |
| `group`                | Optional menu group such as `Fix`, `Explain`, `Create`, or `Run`, at most 64 characters.      |
| `order`                | Optional finite number; omitted actions sort first inside their group.                        |
| `requiredCapabilities` | Optional read-only capability ids, at most 8; the AI bridge checks they are enabled.          |
| `requiredContext`      | Optional `NukeCapabilityContext` fields, at most 8; the AI bridge checks presence.            |
| `prompt`               | A non-empty string (at most 12,000 characters) or a function of the bounded context snapshot. |
| `displayText`          | Non-empty transcript label, at most 200 characters.                                           |
| `capability`           | Optional read-only capability target; the executor still enforces the read-only risk rule.    |
| `command`              | Optional Theia command id, limited to `[A-Za-z0-9._:-]`; never a shell command.               |

A prompt action is declarative. It carries no executable callback, shell string, or arbitrary command. The optional
`command` field names a registered Theia command; the optional `capability` field names a registered capability. An AI
bridge, never the domain widget, decides whether and how to execute either one.

Prompt strings stay within the same 12,000-character limit as the neutral AI command bridge. Context functions are
resolved against the bounded `NukeCapabilityContext` snapshot; a throwing function, a non-string result, or an empty
result is ignored, and an oversized result is clamped before it reaches the chat.

## Registry

Implement `NukePromptActionContribution` and bind it to the contribution provider in your frontend module. `nuke-core`
already binds the provider and registry, so contributors bind only their implementation.

```typescript
@injectable()
export class MyPromptActions implements NukePromptActionContribution {
  registerPromptActions(registry: NukePromptActionRegistry): void {
    registry.register(action);
  }
}
```

```typescript
bind(MyPromptActions).toSelf().inSingletonScope();
bind(NukePromptActionContribution).toService(MyPromptActions);
```

Registry behavior:

- `register` validates every field. An invalid action is logged and skipped; it cannot crash the app.
- Duplicate ids keep the first registration and log the collision once.
- `getAll()` returns a stable order: `group`, then `order`, then `title`, then id. Missing `group`/`order` values sort first.
- `get(id)` returns one action or `undefined`.
- Contributions may be synchronous or asynchronous. `ready` resolves after the initial pass and never rejects; a throwing
  contribution is logged and does not prevent later contributions from registering.
- `onDidChange` fires once after the initial pass and after every later accepted registration. A duplicate or invalid
  registration does not fire it.

## Execution

`nuke-ai` registers the generic command `nuke.ai.askWithPrompt` (`NUKE_AI_PROMPT_COMMAND`). A host resolves a prompt
action and executes:

```typescript
import { resolveNukePromptActionPrompt } from 'nuke-core/lib/common/nuke-prompt-action-protocol';

const prompt = resolveNukePromptActionPrompt(action, context);
if (prompt) {
  await commands.executeCommand(NUKE_AI_PROMPT_COMMAND, {
    prompt,
    displayText: action.displayText
  });
}
```

The host may add an `agentId` or a read-only `precondition` it derives from `requiredContext`/`requiredCapabilities`. The
command accepts `{ prompt, displayText, agentId?, precondition? }` with the 12,000/200 limits. A missing or invalid
argument falls back to a read-only active-context request. The domain checks `CommandRegistry.getCommand` before
rendering the button; when `nuke-ai` is excluded from the build the command is absent, so the action hides.

`nuke.ai.askFestimWithPrompt` (`NUKE_AI_FESTIM_PROMPT_COMMAND`) remains as a one-release compatibility alias. It accepts
the same arguments but always applies the FESTIM case precondition, ignoring a caller-supplied precondition; an invalid
argument falls back to the read-only FESTIM validation request.

## Preconditions

`NukePromptPrecondition` is structurally compatible with the existing AI action preconditions:

- `{ kind: 'context', field, message }` requires one context field. Booleans must be `true`; strings and arrays must be
  non-empty; `activeDocument` needs a non-empty `path`; `activeTab` needs a non-empty `id`; `selection` must have at least
  one entry; `validationSummary` and `runState` only need to be present.
- `{ kind: 'capability', capability, message, input?, isReady? }` requires an enabled capability that reports a ready
  result through `isReady`.

Capability preflight is read-only. The AI bridge refuses a capability whose `risk` is not `read` or whose
`requiresConfirmation` is `true` before calling `invoke`; a failed preflight warns and never opens a chat. A precondition
must never write, run, or ask for confirmation on its own.

## Menu controls

Use `NukeAskAiMenu` from nuke-essentials for a grouped action menu. Set `showLabel={false}` and `showChevron` for a
compact header button that shows the robot and a dropdown chevron. The `label` still supplies the accessible name and tooltip.
Bottom launchers can open the menu upward with `placement="top"` and align it on the leading edge with `align="start"`.

## Related

- [Capability Registry](capability-registry.md) — capabilities, context, change sets, and plans.
- [Context Actions](context-actions.md) — command-backed domain menus.
- [Context and Resources](../../../nuke-ai/docs/dev/context-and-resources.md) — `#nukeContext` and read-only resources.
