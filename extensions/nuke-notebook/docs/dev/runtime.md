# Notebook Runtime Contract

Developer contract for native local notebook execution. The browser-facing wire types are frozen in `src/common/nuke-notebook-protocol.ts`; this page describes the Node/Python runtime behind them.

## Components

- `src/node/nuke-notebook-backend-service.ts` — `NotebookConnectionService` implements `NukeNotebookBackendServiceInterface` per frontend connection, owns an opaque connection-scoped `ownerId`, resolves exact Python targets through `PythonTargetLookup.resolveExactTarget`, and forwards client events through `NukeNotebookClient.onEvent`. `getReadiness()` checks that the helper script exists and gates `ready`/`nativeExecution` on `isNativeNotebookExecutionProfile` (`native` and `native-with-python`); it never spawns anything. `onDidClose()`/`disposeOwner()` release that connection's sessions.
- `src/node/notebook-session-supervisor.ts` — `NotebookSessionSupervisor` owns helper processes, session/document caps, trust checks, batch queueing, event envelopes, output validation/limits, and cleanup. It has a no-arg constructor and `configure(...)` for tests/wiring.
- `src/node/framed-transport.ts` — length-prefixed JSON framing shared with the helper boundary.
- `python/notebook_helper.py` — runs under the selected target interpreter and owns one local Jupyter kernel through `jupyter_client`'s `AsyncKernelManager` with an in-memory `KernelSpec` (`argv = [sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"]`). No global kernelspec or Jupyter server is used.

## Helper Transport

- Frames are a 4-byte big-endian uint32 length followed by that many UTF-8 bytes of JSON. Only stdin/stdout carry frames; helper diagnostics go to bounded stderr, and the kernel is launched with `stdin/stdout/stderr = DEVNULL` so kernel output cannot corrupt protocol frames.
- `MAX_FRAME_BYTES` is `NOTEBOOK_LIMITS.maxFrameBytes` (16 MiB). Decoders reject a declared length above the limit before waiting for or allocating payload bytes, reject malformed JSON, and require the outer value to be a JSON object. Errors are bounded and never echo payload content; both sides treat a framing error as transport loss. Unknown JSON fields are ignored for forward compatibility.
- Helper launch: `<target executable> -I <notebook_helper.py> --cwd <cwd> --runtime-root <private dir>`, `shell: false`. The helper environment is the target launch record's filtered environment (plus optional test/harness env); `process.env` credentials are never inherited.
- The per-session runtime directory is created with `mkdtemp` mode `0700` (under `os.tmpdir()` or a configured base). Connection files are written inside it with owner-only permissions; the kernel `cwd` is the requested document directory. POSIX uses local IPC sockets when the socket prefix fits the platform limit, otherwise `tcp` on `127.0.0.1`.

### Commands (Node -> helper)

| Frame              | Fields                                                                                                | Meaning                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `start`            | `cwd`, `targetId`, `targetRevision`, `generation`                                                     | Start the kernel in `cwd`; helper replies `ready` or `error`.                                                        |
| `executeBatch`     | `runId`, `generation`, `cells[{cellHandle, cellId?, sourceVersion, source, language}]`, `stopOnError` | Run Python cells sequentially in one active batch.                                                                   |
| `inspectVariables` | `requestId`, `generation`, `schemaVersion`                                                            | Fixed bounded idle-kernel variable summary; reply with `result` (no notebook/history events; execute hooks may run). |
| `interrupt`        | `requestId`, `generation`                                                                             | Call `interrupt_kernel()`; reply with a `result` acknowledgement.                                                    |
| `restart`          | `requestId`, `generation` (new generation)                                                            | Cancel the active batch, restart the kernel, clear display state, then send `ready` and `result`.                    |
| `shutdown`         | `requestId`, `generation`                                                                             | Cancel work, shut down the kernel, remove connection/runtime files, reply with `result`, and exit.                   |

### Frames (helper -> Node)

- `ready` — `{protocol, pythonVersion, generation}` after startup/restart. `pythonVersion` is `platform.python_version()`; no connection secrets or paths are sent.
- `result` — `{command, requestId, ok, generation, error?}` for `interrupt`/`restart`/`shutdown`; `inspectVariables` adds `schemaVersion`, `variables[{name,type}]`, `totalCount`, `truncated`, `snapshotSequence` on success or a bounded `error` (`busy`, `timeout`, `unsupported`, `kernelExited`, `transportLost`, `outputLimited`). The helper evaluates fixed `user_expressions` with an empty `silent=True`, `store_history=False` execute request only while `run_task` is idle; it compares exact built-in value types without repr/str/len/attribute/property access, excludes private/IPython names, skips unsupported names (over 80 Unicode code points or control characters) while `totalCount` counts all eligible user names and `truncated` reports skipped or capped names, bounds rows to 100 names and types to 24 chars, enforces the 64 KiB summary byte limit before literal parsing, and uses a 2 s timeout. It never emits notebook cell/batch events or changes execution counts/history, but this is not read-only: because it uses a kernel execute request, registered IPython execute hooks such as `post_execute` may run and product copy/docs disclose that. The supervisor rejects concurrent inspection/batch dispatch and validates the response before returning `InspectVariablesResult` (schema version, generation, owner, document revision, idle `ready` status, row/byte bounds).
- `error` — `{error:{code, message, retryable?, terminal?}}` for startup/setup failures (`setupRequired` when `jupyter_client`/`ipykernel` are missing or below the supported minimum).
- `fatal` — `{error}` when the kernel dies unexpectedly (`kernelExited`); supervisor fails the session and cleans up.
- Batch events carry `generation` and `runId`; supervisor rejects any frame whose generation is not current or whose `runId` is not the active batch:
  - `executionInput`: `{runId, cellHandle, executionCount?}`
  - `output`: `{runId, cellHandle, output:{outputId, items[{mime, data, encoding}], metadata?}, append}`
  - `outputUpdate`: `{runId, cellHandle, outputId, items, metadata?}`
  - `outputClear`: `{runId, cellHandle, wait?}`
  - `cellFinished`: `{runId, cellHandle, status: ok|error|interrupted|skipped|failed, executionCount?, error?}`
  - `batchFinished`: `{runId, status: ok|error|interrupted|cancelled, error?}`

### Output Semantics

- **Streams:** helper coalesces stream chunks (flush on newline, 4 KiB, 50 ms timer, or cell end) into `output` events with `append: true` and a stable `outputId` per cell/stream/epoch. The frontend appends items to the existing output with that `outputId`, or creates it when absent.
- **Rich/display/error outputs:** `append: false` with a new `outputId`. `image/png`, `image/jpeg`, `image/gif`, `image/webp`, and `image/bmp` are base64 (`encoding: "base64"`); text and JSON-like values are normalized to UTF-8 strings, arrays/lists/dicts to JSON strings; text MIME list-of-strings values are joined. Python errors use `application/vnd.code.notebook.error` with JSON `{name, message, stack}`.
- **Display updates:** `display_data`/`update_display_data` `transient.display_id` values map session-wide to the original `outputId` and `cellHandle`; updates emit `outputUpdate` targeting that original cell and output. The map clears on restart.
- **clear_output:** `wait: false` (or a deferred `wait: true` when the next output arrives) is emitted helper-side as `outputClear` with `wait: false`; a pending clear with no following output leaves previous output in place. A clear also discards buffered stream data and starts a new stream output id epoch.
- **Limits (enforced by helper and supervisor):** source cell <= `maxSourceBytes` (1 MiB); rich item <= `maxRichItemBytes` (8 MiB); per-cell output <= `maxCellOutputBytes` (16 MiB); metadata <= 64 KiB. Exceeding a limit emits one visible `text/plain` truncation notice (`[Output truncated: display limit reached]`) per cell and drops further output for that cell while cell/batch status events continue.

## Session Policy

- `startSession` rejects untrusted workspaces, cwds outside `workspaceRoot` when supplied, missing/non-absolute cwds, mismatched or unavailable/stale targets, and missing helper executables with bounded `NotebookError` values. Errors never include executable paths, environments, or raw stderr.
- Caps: `maxSessionsPerOwner` (default 4) and `maxSessionsTotal` (default 32). Over-cap requests return `busy` with bounded active session IDs; sessions are never silently evicted.
- One live session exists per `(owner, workspaceId, uri, modelId)`. A matching start (same target id/revision, cwd, and document revision) returns the existing session for split editors; a differing target/parameters returns `busy` naming the active session.
- Session IDs are random UUIDs, generation starts at 1, and sequence numbers are per-session monotonic starting at 1 across generations. Every event carries `schema` (`NUKE_NOTEBOOK_SCHEMA_VERSION`), `sequence`, `sessionId`, and `generation`.
- `executeBatch` verifies owner, document model/revision, session generation, Python cell language (`python`/`py`/`python3`), and source size before queueing. Concurrent batches on one session run sequentially behind one queue; each batch execution re-checks session/generation state. `inspectVariables` additionally requires the session to be idle `ready` with no active/queued batch or other inspection, sends only the fixed request (`schemaVersion`, `session`, `document`), waits at most `NOTEBOOK_VARIABLE_LIMITS.inspectTimeoutMs + 500` ms, and cancels a pending inspection when restarting/shutting down.

## Lifecycle and Cleanup

- **Interrupt:** supervisor emits `interrupting` when a batch is active, sends `interrupt` and waits up to `interruptAckMs` (5 s). A missing ack returns `timeout`; a late result is ignored. The helper marks the active cell `interrupted`, skips remaining cells, and finishes the batch as `interrupted`.
- **Restart:** cancels any active batch locally (`cellFinished: interrupted`, `batchFinished: cancelled`), increments the generation immediately so old-generation frames are dropped, sends `restart`, waits for the helper `ready` + `result` within the startup timeout, then emits `ready` with the new generation. Restart failure tears the session down as failed.
- **Shutdown:** emits `shuttingDown`, cancels queued/active work, rejects pending commands, sends `shutdown`, waits up to `shutdownGraceMs` for graceful exit, then signals the exact helper process group (`SIGTERM` on POSIX `-pid` because the helper is spawned detached; Windows `child.kill`), waits a bounded interval, then escalates to `SIGKILL`. No process-name kills are used. The private runtime directory is removed even on failure/crash/transport loss, and the helper's `finally` shuts down the kernel through `shutdown_kernel(now=True)` and removes connection/IPC files.
- **Unexpected exit / kernel crash / transport loss:** active batch gets a failed `cellFinished` (when a cell is active) and a terminal `batchFinished`; pending commands reject; `sessionStatus failed` carries `kernelExited` or `transportLost`; the process/private directory are cleaned and code is never replayed. Late helper frames are ignored.
- **Dispose/shutdown:** `disposeOwner(ownerId)` shuts down only that owner's sessions (used on RPC close); `shutdownAll()` shuts down every session.
- **Session restart in the browser service:** an explicit confirmed `restartNotebook(uri, true)` after a helper/transport failure that cleared the live session but retained the confirmed target starts a fresh `startSessionInternal` on that exact target revision and returns its generation; it never replays previous cells. Restart without a target still reports no active session.

## Tests

- TypeScript: `src/node/framed-transport.test.ts`, `src/node/notebook-session-supervisor.test.ts`, `src/node/nuke-notebook-backend-service.test.ts` via `npx vitest run ...`.
- Python: `tests/python/test_notebook_helper.py` covers framing, MIME/limit/clear-output state machines, and dependency checks in the minimal profile. The real helper/kernel integration test auto-runs when `jupyter_client` and `ipykernel` are importable and skips otherwise.
