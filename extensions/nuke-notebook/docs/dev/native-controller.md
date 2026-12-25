# Native Notebook Controller

The native notebook frontend runs standard `.ipynb` cells through Theia's stock notebook UI without
`ms-toolsai.jupyter` or `ms-python.python`. Only `vscode.ipynb` serializes notebooks; all execution goes
through opaque Python target ids/revisions and connection-scoped backend sessions. Native execution is gated by
`isNativeNotebookExecutionProfile` (`native` — the default profile — and `native-with-python`); explicit
`legacy` and `bridge` keep the Jupyter plugin route and `minimal` prunes optional native tools.

## Frontend Pieces

- `src/browser/notebook-document-identity.ts` — pure model-instance identity and reference tracking.
  Every live `NotebookModel` instance receives a fresh `modelId` from a `WeakMap`; `DocumentRef` carries
  workspace, URI, model id and revision, and `CellRef` carries an optional document cell id, the live
  handle and a cell source version. Cells are never addressed by array index. Source edits, language
  changes and structural edits advance revisions; output/metadata events do not. `CellRef` freshness
  detects edits and removals while a cell is running.
- `src/browser/notebook-output-mapper.ts` — pure translation of `executionInput`, `output`,
  `outputUpdate`, `outputClear` and `cellFinished` events into Theia `CellExecuteUpdate` values.
  New output blocks become an appended `CellOutput` with its stable `outputId`; stream continuation for
  the same `outputId` becomes an appended `OutputItems` update. `clear_output(wait=True)` is deferred
  until the next output and dropped at cell finish. Output items are sanitized: invalid encodings,
  malformed base64, oversized items (default `NOTEBOOK_LIMITS.maxRichItemBytes`), per-cell overflow and
  active script-bearing MIME types (`text/html`, `image/svg+xml`, JavaScript, etc.) are dropped with a
  plain-text notice. Unknown MIME types stay raw and inert. Empty output items are skipped. Error MIME is
  normalized to the JSON `{ ename, evalue, traceback }` shape. `outputUpdate` uses `OutputItems` with
  `append: false`; Theia's item update has no metadata field, so metadata is retained only in the
  mapper's tracked output.
- `src/browser/notebook-rpc-client.ts` — reverse-RPC target (`NukeNotebookClient`) and request facade.
  `onEvent(event)` is the backend callback; accepted events are exposed through `onDidReceiveEvent`.
  `NotebookEventGate` validates schema version `NUKE_NOTEBOOK_SCHEMA_VERSION`, envelope shape, generation
  and strictly increasing per-session sequence numbers. A newer generation accepts a fresh sequence
  baseline; stale generations and duplicate/out-of-order events are rejected with a warning and
  `onDidRejectEvent`. Connection loss resets the gate, clears active runs and fires
  `onDidLoseConnection`. Request helpers delegate to the attached proxy; `createRunId()` and
  `registerRun()` own client-side run correlation.
- `src/browser/notebook-session-service.ts` — `NotebookSessionService` owns one active session per
  notebook model, the per-document execution queue, target confirmation/switch rules, readiness
  caching and Theia `CellExecution` lifecycle. It delegates state transitions to core `CellExecution`
  (`confirm` before dispatch, `update` from mapper, `complete` exactly once), guards against executions
  completed externally by Theia, and appends plain-text notices for skips, failures, cancellation and
  stale results (metadata `nukeNotebook.stale = true`). A single `executeBatch` request carries one cell
  so queued cells are snapshotted at request time and can be skipped if edited, removed or cancelled
  before dispatch; stop-on-error completes remaining cells with skipped notices. Workspace trust is
  checked before any backend spawn. Model removal and connection loss cancel local work and shut down
  the backend session.
- `src/browser/kernel/native-notebook-kernel.ts` — `NativeNotebookKernel` implements Theia's
  `NotebookKernel` for one `PythonTargetRef` revision. Ids are
  `nuke-notebook.python.<targetId>.<revision>`, labels are target display names, descriptions are
  `Python <version>`, details carry the path only when names are ambiguous, supported languages are
  `['python', 'py']`, interrupt/execution-order capabilities are enabled, and preload lists are empty.
  Execution failures are caught and forwarded to `failExecutionRequest` so pending executions never stay
  unconfirmed.
- `src/browser/kernel/kernel-controller.ts` — `NotebookKernelController` registers one kernel per live
  target revision, refreshes on Core `onEnvironmentChanged`, removes stale kernels and exposes
  `selectKernelForNotebook(kernel, model)` for explicit custom selection plus
  `resolveKernelForExecution(model)`. The stock kernel picker lists the registered kernels directly.
  For a sole auto-suggested target, the session service prompts with `QuickPickService` before the first
  spawn unless the target/kernel was explicitly confirmed. Explicit picker selections are observed via
  `onDidChangeSelectedKernel`; auto-selection during stock execution is ignored via a microtask guard.
  With the backend RPC available, registration waits for a positive `{ready: true, nativeExecution: true}`
  readiness response; pending, rejected, disabled or helper-unavailable readiness registers no kernels,
  environment-change events never trigger an implicit registration while disabled, and an explicit
  refresh re-probes readiness before registering. The backend connection resolves its plugin profile
  once at connection creation so readiness and execution gating always agree.
  `getReadinessState()` and `onDidChangeReadiness` expose the
  `unknown`/`pending`/`enabled`/`disabled`/`helper-unavailable`/`error` resolution to the Workbench
  runtime banner. Profile-disabled (`disabled`) maps to neutral kernel-selection onboarding, while
  `helper-unavailable` (native profile with a missing helper) and `error` (rejected or malformed
  readiness probe) render warnings with Retry; `isNativeExecutionEnabled()` is false in every
  non-enabled state. After a helper/transport failure clears the live session, an explicit confirmed
  restart starts a fresh session on the same confirmed target without replaying cells.

## DI Bindings

The coordinator owns module wiring. Required frontend bindings:

```ts
import { WebSocketConnectionProvider } from '@theia/core/lib/browser';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { NotebookRpcClient } from './notebook-rpc-client';
import { NotebookSessionService } from './notebook-session-service';
import { NotebookKernelController } from './kernel/kernel-controller';
import {
  NukeNotebookBackendService,
  NukeNotebookBackendServiceInterface,
  NUKE_NOTEBOOK_BACKEND_PATH
} from '../common/nuke-notebook-protocol';

bind(NotebookRpcClient).toSelf().inSingletonScope();
bind(NukeNotebookBackendService)
  .toDynamicValue((ctx) => {
    const rpcClient = ctx.container.get(NotebookRpcClient);
    const proxy = ctx.container
      .get(WebSocketConnectionProvider)
      .createProxy<NukeNotebookBackendServiceInterface>(NUKE_NOTEBOOK_BACKEND_PATH, rpcClient);
    rpcClient.setBackend(proxy);
    return proxy;
  })
  .inSingletonScope();
bind(NotebookSessionService).toSelf().inSingletonScope();
bind(NotebookKernelController).toSelf().inSingletonScope();
// Eagerly instantiate the controller so kernels register on startup.
bind(FrontendApplicationContribution)
  .toDynamicValue((ctx) => {
    ctx.container.get(NotebookKernelController);
    return {};
  })
  .inSingletonScope();
```

The backend must expose `JsonRpcConnectionHandler<NukeNotebookClient>(NUKE_NOTEBOOK_BACKEND_PATH, client => backend)`
so the backend service can deliver events through `client.onEvent(event)`. The frontend proxy is bound to
`NukeNotebookBackendService`; `NotebookSessionService` injects it alongside `NotebookRpcClient`, plus
Theia's `NotebookService`, `NotebookKernelService`, `NotebookExecutionStateService`,
`NukeCoreService`, `WorkspaceService`, `WorkspaceTrustService`, `MessageService` and `QuickPickService`.
All of those are existing DI symbols; no additional bindings are needed for them.

## Session And Target Rules

- `startSessionForNotebook(uri, targetRef)` validates workspace trust (`WorkspaceTrustService.getWorkspaceTrust() === true`),
  builds `DocumentRef`, resolves `cwd` from the document directory or a workspace root, and sends
  `workspaceTrusted: true` only after the check passes. Untrusted workspaces return a `denied` error
  without calling the backend.
- `ensureTargetForNotebook(model)` returns a live session target or a confirmed target, otherwise the
  Core-selected or sole suggested target. `selectTargetForNotebook(uri, targetRef, { confirmSwitch })`
  requires `confirmSwitch: true` before replacing a live session, forces a readiness probe before
  shutdown, and only then shuts down the old session and starts the new target. A failed probe keeps the
  old session intact; a failed start after shutdown records a failed state with no session.
- `listTargetsWithReadiness()` calls Core's `listPythonTargets({ searchWorkspace: true })`, probes each
  target revision through `getTargetReadiness()` with bounded concurrency (4), caches/coalesces probes
  by target id + revision, and returns selected flags and `NotebookReadiness`. `prepareInstall(target)`
  invalidates the target's cache entry and prepares targeted install commands for
  `getNotebookRuntimePackages()`. `invalidateTargetReadiness()` and `invalidateReadinessCache()` are
  available after manual environment changes.
- `restartNotebook(uri, confirmed)` and `selectTargetForNotebook` reject without explicit confirmation.
  Restart cancels active/queued work, updates the session generation and resets the kernel process;
  shutdown cancels work, returns the target to stopped and clears the session. `listSessions()` returns
  active summaries with notebook name, interpreter display, status, start time and session ref (scoped to
  this frontend connection by the backend). `getSessionState(uri)` exposes status, target, error, active
  and queued handles and confirmation state for commands; `onDidChangeSessions` fires on lifecycle
  changes.
- `interruptNotebook(uri)` and `cancelCellsFromKernel(uri, handles)` mark queued cells done with
  cancellation notices and interrupt the active cell. An acknowledged interrupt waits for the backend
  `cellFinished`/`batchFinished` event (or a bounded acknowledgement timeout) before failing the cell;
  a rejected interrupt completes it immediately. The kernel adapter's `failExecutionRequest` fallback
  confirms and completes any remaining pending execution.

## Verification

```bash
npx vitest run extensions/nuke-notebook/src/browser/notebook-document-identity.test.ts \
  extensions/nuke-notebook/src/browser/notebook-output-mapper.test.ts \
  extensions/nuke-notebook/src/browser/notebook-rpc-client.test.ts \
  extensions/nuke-notebook/src/browser/notebook-session-service.test.ts \
  extensions/nuke-notebook/src/browser/kernel/native-notebook-kernel.test.ts \
  extensions/nuke-notebook/src/browser/kernel/kernel-controller.test.ts
npx tsc -p extensions/nuke-notebook/tsconfig.json --noEmit
```
