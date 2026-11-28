# Capability Registry

`nuke-core` owns the neutral cross-extension capability contract. Domain extensions expose actions by registering a `NukeCapability`; consumers read the same registry without importing the contributing extension. The contract has no AI, CAD, or OpenMC dependency, so an extension can be AI-drivable without depending on an AI package.

The public types and DI tokens live in [`src/common/nuke-capability-protocol.ts`](https://github.com/nukehub-dev/nuke-ide/blob/main/extensions/nuke-core/src/common/nuke-capability-protocol.ts). The registry, validation helpers, and context service live in `src/browser/capabilities/`.

## Registering a capability

Implement `NukeCapabilityContribution` and bind it to the contribution provider in your frontend module. `nuke-core` already binds the provider, registry, and context service, so contributors only bind their own implementation.

```typescript
import { injectable } from '@theia/core/shared/inversify';
import { NukeCapabilityContribution, NukeCapabilityRegistry } from 'nuke-core/lib/common/nuke-capability-protocol';

@injectable()
export class MyCapabilityContribution implements NukeCapabilityContribution {
  registerCapabilities(registry: NukeCapabilityRegistry): void {
    registry.register({
      id: 'nuke.example.describeProject',
      title: 'Describe project',
      description: 'Return a summary of the active project.',
      category: ['Example', 'Project'],
      inputSchema: {
        type: 'object',
        properties: {
          includeFiles: { type: 'boolean', description: 'Include file names in the summary.' }
        }
      },
      risk: 'read',
      invoke: async (input, context) => ({
        ok: true,
        data: { workspaceRoots: context.workspaceRoots, input }
      })
    });
  }
}
```

```typescript
import { NukeCapabilityContribution } from 'nuke-core/lib/common/nuke-capability-protocol';

bind(MyCapabilityContribution).toSelf().inSingletonScope();
bind(NukeCapabilityContribution).toService(MyCapabilityContribution);
```

Every invocation returns a `NukeCapabilityResult` with `ok` plus optional `data`, `message`, `warnings`, `artifacts`, `preview`, `changeSet`, `undoToken`, `nextActions`, `plan`, and `handle`. Use `artifacts` and `preview` for verifiable output, and mark previews that cannot fully represent the result with `truthful: false` and `limitations`.

## Validation

`register` validates the static contract and logs and skips invalid capabilities; one broken extension never breaks the registry.

- `id` must match `nuke.<domain>.<verbNoun>`, for example `nuke.cad.exportDagmc`.
- `title` and `description` must be non-empty strings.
- `inputSchema.type` must be `object` and `inputSchema.properties` must be present.
- `risk` must be `read`, `write`, `execute`, or `destructive`.
- `version`, when present, must be an integer `>= 1`; omitted capabilities are version `1`.
- `invoke` must be a function; `when`, when present, must be a function.
- Duplicate ids keep the first registration. The registry logs the first collision for an id once, with both contributing sources, and ignores later duplicates.

The exported `validateCapability(capability)` and `validateCapabilityInput(capability, input)` helpers return human-readable problem strings. Input validation checks required keys and top-level primitive types only; nested schemas, enums, and additional properties are the capability's responsibility.

Use `isWithinWorkspace(candidate, roots)` before touching files. It accepts only absolute candidates inside an absolute workspace root and rejects sibling folders with a shared prefix, `..` traversal, relative roots, and an empty root list.

## Versioning

`NukeCapability.version` is an optional contract version. The registry stores every capability with an explicit version, defaulting to `1` when the contribution omits it, and rejects a supplied value that is not an integer `>= 1`.

- **Additive changes stay compatible.** New optional input fields, new result fields, extra tags, and extra examples keep the current version.
- **Breaking changes bump the version.** Changing the meaning of an existing field, removing an accepted input, or changing the input/output schema shape increments it.
- **Consumers report, they do not negotiate.** Catalog rows, MCP capability descriptors, and local metrics carry the effective version. There is no minimum-version gate, feature negotiation, or rejection based on version in this contract.
- **Ids stay the identity.** Versioning never changes the capability id; a breaking contract change reuses the same id with a higher version.

## Risk and annotations

When `annotations` is omitted, the registry derives MCP-style hints from `risk`:

| Risk          | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
| ------------- | ------------ | --------------- | -------------- | ------------- |
| `read`        | `true`       | `false`         | `true`         | `false`       |
| `write`       | `false`      | `false`         | `false`        | `false`       |
| `execute`     | `false`      | `false`         | `false`        | `false`       |
| `destructive` | `false`      | `true`          | `false`        | `false`       |

Explicit annotations win, but a value that contradicts the risk is logged as a warning. Set `requiresConfirmation` for actions that must be confirmed independently of the risk level, and `undoable` when the handler can issue an `undoToken`.

## Change sets and undo

A write capability that changes structured state previews and applies in two steps. The preview (read risk) validates the proposed edits, builds the diff, and returns a `changeSet` whose `applyCapability` names the write capability to apply it. The apply capability (write risk, `requiresConfirmation: true`) applies the same edits, returns the `changeSet` without `applyCapability`, and adds an `undoToken`.

```typescript
const changeSet: NukeChangeSet = {
  id: 'proposal-1',
  title: 'Run settings',
  summary: 'Increase batches and particles per batch.',
  changes: [
    { path: 'run.batches', label: 'Batches', kind: 'update', before: 100, after: 200 },
    { path: 'run.particles', label: 'Particles per batch', kind: 'update', before: 1000, after: 5000 }
  ],
  applyCapability: 'nuke.example.applySettings'
};
```

`NukeChange.kind` is `add`, `update`, or `remove`; `before` is omitted for adds and `after` for removes. `NukeChangeSet.id` is the proposal identity the write capability expects in its input.

The apply capability registers the reverse handler and returns the token:

```typescript
import { inject } from '@theia/core/shared/inversify';
import { NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';

@inject(NukeUndoService) protected readonly undoService: NukeUndoService;

const { applyCapability: _appliedBy, ...appliedChangeSet } = changeSet;
const undoToken = this.undoService.register({
  title: 'Settings change',
  undo: async () => {
    // Verify the current state still matches what was applied, then restore
    // only the changed paths.
    return { ok: true, message: 'Settings change undone.' };
  }
});
return { ok: true, changeSet: appliedChangeSet, undoToken, message: 'Settings applied.' };
```

- `register` returns an opaque UUID token and fires `onDidChange`.
- `undo` runs the handler, removes the token only when the result is `ok: true`, and fires `onDidChange` on removal.
- A failing or throwing handler keeps the token so the caller can retry; thrown errors become `{ ok: false, message }` and `undo` never rejects.
- Concurrent calls for the same token run the handler once; later callers are rejected while the first call is in flight.
- An unknown, already-redeemed, or expired token returns `{ ok: false, message: 'This change can no longer be undone.' }`.
- The service is a frontend singleton backed by memory only. Tokens are never persisted, so undo does not survive a reload or IDE restart.
- `nuke-ai` appends an audit line for every result that carries a `changeSet` or `undoToken` under `<workspace>/.nuke-ide/ai/edits.jsonl`. It stores a SHA-256 hash of the token, never the token itself, and it is not an undo source. Reopening the project discards every undo token. See [Local Audit Logs](../../../nuke-ai/docs/user/audit.md).
- Undo handlers must verify the state they are restoring and touch only the paths they changed; never replace the whole settings object.

`undoable: true` on the capability marks that it can issue an `undoToken`; it does not create the handler. Consumers display the diff from `changeSet` and call `NukeUndoService.undo(token)` after explicit confirmation.

## Plans

A plan groups several scoped changes from one domain so a user can review and apply them once. The protocol lives in
[`src/common/nuke-plan-protocol.ts`](https://github.com/nukehub-dev/nuke-ide/blob/main/extensions/nuke-core/src/common/nuke-plan-protocol.ts);
the executor is `NukePlanService` in `src/browser/capabilities/nuke-plan-service.ts` and is bound as a frontend singleton.

```typescript
import { NukePlanService } from 'nuke-core/lib/browser/capabilities/nuke-plan-service';

const preview = await planService.preview(
  {
    title: 'Tune the case',
    summary: 'Lower the timestep and raise the particle count.',
    steps: [
      { id: 'settings', title: 'Solver settings', previewCapability: 'nuke.festim.previewSettingsChange', previewInput: {} },
      { id: 'boundary', title: 'Boundary conditions', previewCapability: 'nuke.festim.previewBcChange', previewInput: {} }
    ]
  },
  context
);

if (preview.ok) {
  const applied = await planService.apply(preview.plan!.id, { confirmed: true, context });
}
```

- A draft holds at most 8 steps with unique ids. Each step names a `read` preview capability; the executor rejects `write`,
  `execute`, and `destructive` preview capabilities before invoking them.
- All steps must belong to one capability domain (`nuke.<domain>`), including each resolved apply capability. Cross-domain work is
  a sequence of plans with explicit handoff artifacts, not one plan.
- Every preview result must carry a `changeSet` with a non-empty id. The step's explicit `applyCapability` wins; otherwise
  `changeSet.applyCapability` is used and must resolve to a registered non-read capability.
- `(previewCapability, proposalId)` and `(applyCapability, proposalId)` pairs are unique inside a plan.
- Plans are deep-cloned in memory, expire after 10 minutes, and the store keeps at most 20 plans (the oldest is dropped). `get` and
  `list` return copies; `list` is newest first. `cancel` only cancels a plan that has not been applied.
- `apply` requires `confirmed: true` and a capability context that matches the preview snapshot: workspace roots and the active
  CAD / FESTIM / OpenMC / dataset paths must be unchanged. A context mismatch, expiry, cancellation, or missing plan is a hard
  failure and no capability is invoked.
- Steps apply sequentially with `applyInput ?? { proposalId }`. The first failed step stops the plan; completed steps are rolled
  back in reverse order through their `undoToken`s. `rollback` is `complete` only when every completed step was reversed,
  `partial` when some completed step remains or lacked a token, and `failed` when every completed step had a token and every undo
  failed. `ok` is never true for a partial plan.
- On full success the executor registers one plan-level undo entry that redeems the step tokens in reverse order and succeeds only
  when every step undo succeeds. A step without an undo token still applies but makes the plan `partial`; the result reports the
  affected step and never exposes a plan undo token.
- The executor does not reimplement domain proposal validation or stale checks; the domain apply capability remains the source of
  truth. It does not persist plans or redeem step tokens itself.
- `NukeChangeHistory` records applied changes in memory (max 20, newest first) with `token`, `title`, `domain`, `planId`, `stepId`,
  and `at`. It never redeems tokens; `NukeUndoService` owns redemption.
- `NukeCapabilityResult.plan` may carry a `NukePlanSummary` for plan-aware consumers. Single-change capabilities stay unchanged, and
  there is no generic `nuke.plan.*` capability in this contract; consumers call the service directly.

## Registry behavior

- `get(id)` returns one capability or `undefined`.
- `getAll()` returns a stable order: category path, then title, then id.
- `getEnabled(context)` filters on each capability's optional `when(context)` predicate. A throwing predicate is logged and treated as disabled.
- `ready` resolves after the initial contribution pass and never rejects.
- DI resolution stays synchronous: the eager pass starts from a synchronous `@postConstruct` wrapper, while `initialize()` returns the async pass and `ready` awaits it.
- `onDidChange` fires once after the initial pass and once per later registration batch. Consumers must debounce.

## Context contributions

Extensions publish ambient state with `NukeCapabilityContextContribution`. Each contribution returns a partial context and may expose an `onDidChangeContext` event.

```typescript
import { injectable } from '@theia/core/shared/inversify';
import { Emitter } from '@theia/core/lib/common/event';
import { NukeCapabilityContext, NukeCapabilityContextContribution } from 'nuke-core/lib/common/nuke-capability-protocol';

@injectable()
export class MyContextContribution implements NukeCapabilityContextContribution {
  protected readonly onDidChangeContextEmitter = new Emitter<void>();
  protected currentDocument: { uri: { toString(): string } } | undefined;
  readonly onDidChangeContext = this.onDidChangeContextEmitter.event;

  getContext(): Partial<NukeCapabilityContext> {
    return { activeCadDocument: this.currentDocument?.uri.toString() };
  }
}
```

```typescript
import { NukeCapabilityContextContribution } from 'nuke-core/lib/common/nuke-capability-protocol';

bind(MyContextContribution).toSelf().inSingletonScope();
bind(NukeCapabilityContextContribution).toService(MyContextContribution);
```

The context fields are `workspaceRoots`, `activeCadDocument`, `activeOpenmcProject`, `activeFestimCase`, `hasFestimCase`, `activeDataset`, `hasDagmcViewer`, `activeExtension`, `activeDocument`, `activeTab`, `activePath`, `selection`, `runState`, `validationSummary`, and `signal`. `NukeCapabilityContextService.getContext()` awaits async contributions, merges their partials in contribution order, always adds the absolute workspace roots from `WorkspaceService`, and returns a frozen snapshot. A failing contribution is logged and skipped.

- Only the declared fields are copied from a contribution. Unknown keys, class instances, and circular values are ignored, so a domain service or model never reaches a capability or a prompt.
- A later contribution wins for a whole key, including an explicit `undefined` clear; there is no per-key ownership or deep merge. Workspace roots are authoritative: a contribution cannot replace them.
- `selection` keeps at most 20 valid entries. Entity kinds and ids are required, labels are bounded, and each metadata bag keeps at most eight string/number/boolean entries with bounded keys and values.
- The merged snapshot is bounded to 8 KiB. When it is oversized, the service drops selection metadata and labels, the active tab, the validation summary, the run state, selection entries, the active path, the active document, the active extension, then the legacy active paths. Only a pathological workspace-root list is capped last; roots stay in order and are never reordered. Nested boxes are frozen.
- `onDidChangeContext` fires when any contribution event or the workspace roots change, debounced by one microtask. Disposing the service or a listener stops notifications.

## Related

- [Prompt Actions](prompt-actions.md) — declarative AI prompt actions and the generic prompt command bridge.
- [Integrating a New Domain Extension](../../../nuke-ai/docs/dev/domain-extension-integration.md) — the end-to-end AI exposure checklist for a new solver or domain extension.
