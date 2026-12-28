# Files, saving and trust

Nuke Notebook keeps standard `.ipynb` files as the only notebook format and keeps all output rendering passive and host-owned. The pure contracts live in `src/common/notebook-file-contract.ts` and `src/common/notebook-trust-policy.ts`; save coordination lives in `src/browser/editor/`.

## Notebook file contract

`src/common/notebook-file-contract.ts` owns nbformat 4 parsing, validation and safe edits:

- `parseNotebookDocument(text)` and `validateNotebookRoot(root)` accept nbformat 4.x, including older minors without cell ids (for example 4.2) and 4.5 cell ids. Invalid JSON, malformed cells and non-4 formats fail closed with `{ valid: false, readOnlyReason }`; formats are never converted implicitly.
- Newer additive minors (above 4.5) are accepted with a warning. Unknown root, cell, metadata, attachment and MIME fields are preserved by `snapshotDocument` and `applySingleSourceEdit`.
- `applySingleSourceEdit(document, index, source)` edits one cell's source without mutating the input or changing cell order, ids, execution counts (`null` included), outputs, metadata, attachments or unknown fields. Line endings are JSON text semantics: parsing exposes `\n` in values, `parseNotebookDocument` reports the structural newline, and `serializeNotebookDocument(document, { newline: '\r\n' })` restores CRLF structure.
- `isSupportedPythonKernel`, `getNotebookLanguage` and `getPythonExecutionBlockReason` guard Python execution without rewriting non-Python notebooks. `isRawCell`, `isCodeCell` and `isMarkdownCell` recognize cell kinds; raw cells stay inert.
- `generatePortablePythonKernelMetadata()` returns only standard portable `kernelspec`/`language_info` fields with no machine paths.
- `cellIds` and `ensureUniqueCellIds` preserve existing unique ids and assign valid unique ids only when explicitly asked (for duplicated or missing-id cells).
- `injectOptionalProvenance` writes only the namespaced `metadata["nuke-notebook"]` object with `version` and bounded provenance. Machine paths, `file:` URIs, credential-like keys and credential values are dropped. `stripOptionalNukeMetadata` removes only that namespace so removing provenance leaves the rest of the notebook unchanged.

Fixture contracts live in `tests/fixtures/` and are checked by both `src/common/notebook-file-contract.test.ts` and `tests/python/test_notebook_fixtures.py` (which validates every valid fixture with `nbformat` when installed). Fixtures cover mixed 4.5 metadata/attachments/unknown MIME, legacy 4.2 without ids, non-Python kernels, widget state, malformed cells, invalid JSON and CRLF.

## Creation safety

New notebooks are created as untitled models through the built-in `jupyter-notebook` provider (see
[Notebook UX](notebook-ux.md#new-notebook-and-active-context)). Creation never writes a workspace
file, so accepting the default name cannot replace an existing `.ipynb`. The only visible New Jupyter
Notebook action is `nuke.notebook.newJupyterNotebook` when nuke-notebook is included; the built-in
`ipynb.newUntitledIpynb` id remains executable as a hidden alias to that flow. Saving an untitled
notebook uses the explicit Save As path, which asks for confirmation before replacing an existing
file.

## Save As

`src/browser/editor/notebook-saveable-service.ts` rebinds Theia's `SaveableService` and overrides
Save As only for standard `NotebookEditorWidget` instances. It offers a notebook filter, normalizes
omitted, repeated or case-varied `.ipynb` suffixes to one canonical extension before checking or
writing, and reports failures without closing the editor or changing the source model. Saving over
the source URI delegates to the normal save path. Non-notebook widgets use the stock
`FilesystemSaveableService` behavior unchanged.

Existing destinations always require explicit consent for the normalized URI. On the browser dialog
`confirmOverwrite` prompts for the normalized path. In an Electron shell the service always shows its
own in-app confirmation for the normalized URI, including when the path already has the canonical
`.ipynb` suffix, because the native picker's consent is not tied to the destination version token
observed here. The service resolves destination metadata and asks
`NukeNotebookBackendService.readFileVersion` for a strong opaque version token before prompting.
`src/node/notebook-file-writer.ts` derives that token from the normalized destination path, device and
inode identity, high-resolution mtime, byte length and a SHA-256 content digest, so a replacement
cannot match by preserving size and millisecond timestamps; non-regular and missing destinations fail
closed. Consent is bound to the normalized URI and token. The service revalidates the token
immediately after consent and again after serialization; any token change, missing metadata or
non-regular destination cancels the write, warns that the destination changed, and returns to a fresh
Save dialog/consent without touching disk. Explicit overwrites then call
`NukeNotebookBackendService.replaceFileConditional` with the same expected token rather than relying
on the browser `FileService.writeFile` optimistic stat-then-write gap.

`src/node/notebook-file-writer.ts` is the local storage boundary for both Save As outcomes and accepts
only local `file:` `.ipynb` URIs up to 128 MiB. New destinations call `createFileExclusive`: bytes are
written and closed in a unique private temporary entry in the same directory, then published with an
atomic no-replace hard link (`fs.link`) and the owned temporary entry is removed. An existing
destination returns `exists` with its bytes unchanged; unsupported schemes, unavailable hard-link
publishing, invalid paths, permission errors and oversized content fail safely. Failed writes or
closes clean only owned temporary entries and never unlink the public destination, so a competing file
created by another writer survives. Conditional overwrite stages the new bytes the same way, rejects
non-regular destinations before moving them, moves the current destination atomically to a private
displaced entry, recomputes its token at the storage boundary (excluding the service's own rename
effects), and either restores the displaced file no-replace and returns `modified` or publishes the
staged file with a no-replace hard link. Equal-size/timestamp replacements with a different inode and
same-inode edits with preserved size/timestamp fail the token check. A directory or other non-regular
object appearing before the move, or racing into the path before the rename, is handled by type:
linkable non-regular entries such as symlinks are restored with a no-replace hard link so a newly
created public file is not replaced, while a directory is restored to its original pathname only when
the public path is absent instead of becoming a hidden conflict entry. A competing file at that path is
preserved and the displaced object is retained as a recoverable copy. Restoration and publish failures
preserve competing bytes; a concurrent creation at the final publish returns `modified` without
overwriting it. After publishing, the backend rechecks the displaced object's token before removing its
link: bytes written through an already-open handle after validation are retained as a recovery copy
instead of being discarded. This catches completed late handle writes observed at that recheck, but a
portable filesystem check cannot eliminate writes through an already-open handle after the final
recheck, so it is not a claim of atomic compare-and-swap.

When the public path is occupied and publication or restoration cannot put the displaced original back,
or when the post-publish recheck detects late open-handle bytes, the conflicting object is retained
alongside the destination as a discoverable sibling named
`<notebook>.recovered-<timestamp>-<short-id>.ipynb`; on a post-publish detection Save As reports success
with the target snapshot saved and returns `recoveryPath`, while conflict failures return `modified`
with `recoveryPath`. Recovery basenames are budgeted for common filesystem byte limits and the warning
prefix: the stem is truncated on UTF-8 code-point boundaries so the complete sibling name is at most
176 UTF-16 string units and 250 UTF-8 bytes including the timestamp/id suffix and extension; each
complete code point is counted in both units, so emoji are never split and remain within the bounded warning. The frontend shows
a bounded warning (at most 240 UTF-16 string units) that includes the complete recovery basename, abbreviating
an overlong directory prefix with `.../`. `modified` also warns with the destination name and re-prompts
for another name or fresh consent. If a process exits in the short interval after the destination is
moved to a private `.nuke-notebook-<id>.displaced.tmp` entry and before publication, the public pathname
is absent and the original bytes remain only in that same-directory temporary file; there is no automatic
startup recovery, so manual recovery uses that file. If the backend methods are unavailable, Save As
reports an error and leaves the source untouched instead of falling back to a non-exclusive or
unguarded write.

Save As captures the source widget, model, URI and `SafeNotebookModel.contentRevision` synchronously
with serialization; `serialize()` clones notebook data synchronously so later cell insertion,
editing, deletion and asynchronous execution output cannot leak into the snapshot. If the source
revision or identity changes or the source closes during serialization, nothing is written. If it
changes or closes while the write or target open is in flight, the saved snapshot remains on disk,
the open source keeps its newer edits, undo history and dirty state (a closed source is not
resurrected), and a notification reports where the snapshot was written. After an unchanged write
the target is opened first; only if opening succeeds and the source is still current does the old
tab soft-revert and close, so a reopen failure leaves the source usable. Warning notifications are
fire-and-forget so their dismissal lifetime never blocks re-prompting.

`src/browser/editor/notebook-saveable-service.test.ts` and
`src/node/notebook-file-writer.test.ts` cover these contracts with delayed serialization, delayed
write and open replies, source close/retry, pre-prompt/post-consent/post-serialization token races,
conditional backend write/recovery results, unavailable exclusivity/overwrite/version backends, staged
write/close failures with competing destinations, equal-size/timestamp replacement and same-inode
edits, directory rejection and inspection/rename races, hard-link publication and discoverable
conflict restoration on real files. The tracked browser regression spec is
`tests/ui/notebook-save-as-safety.spec.ts`. Electron native
dialog behavior and cross-platform case normalization still need packaged-host verification.

## Save reliability

`src/browser/editor/notebook-save-transaction.ts` is a Theia-free transaction model:

- `NotebookSaveCoordinator.save({ uri, revision, snapshot, persist, ... })` captures an immutable snapshot (with a clone callback for opaque binary outputs), serializes writes per destination URI, checks `expectedVersion` against the current storage version before writing, and returns `{ status: 'saved' | 'conflict' | 'failed' | 'superseded', error? }`.
- `saved` means storage resolved while the live revision was still equal to the snapshot revision and no newer save was queued. `conflict` means the file changed externally (or the provider rejected an optimistic write with `FILE_MODIFIED_SINCE`) and nothing was overwritten. `superseded` means an edit or newer save happened during the write; callers keep the newer dirty state. Failures never mutate storage or clear dirty state. `SafeNotebookModel` reports conflicts/write failures through `MessageService` while keeping the model dirty (headless model tests without `MessageService` receive the rejection).

`SafeNotebookModel` extends Theia's `NotebookModel` to replace the stock save path that cleared dirty state before serialization and did not await `writeFile`:

- Revisions advance on content, cell insertion/deletion, cell content, output, language, metadata and dirty events. `save()` clones `getData()` plus the current revision synchronously, then awaits baseline stat loading, serializes that immutable snapshot via `props.serializer.fromNotebook`, writes through `FileService.writeFile` (using optimistic `etag`/`mtime` from the last accepted stat when available), and awaits storage.
- Baseline fingerprints are captured on initialize, the first save and revert; our own successful write updates the baseline. If the on-disk stat changed since the baseline, the save fails with `NotebookSaveConflictError`, keeps dirty state and leaves the file untouched.
- `dirty` and `dirtyCells` clear, and `onDidSaveNotebook` fires, only after storage accepts the snapshot and the model revision still matches. Serialization/write failures rethrow with dirty state and bytes intact. Edits during a write leave the notebook dirty with newer content. Read-only resources refuse to save.
- Writes share one module-level `NotebookSaveCoordinator<NotebookData>`. To use the class, the frontend module owns a notebook model factory that creates the normal child container, rebinds `NotebookModel` to `SafeNotebookModel`, and resolves it:

  ```ts
  const child = createNotebookModelContainer(parent, props);
  child.rebind(NotebookModel).to(SafeNotebookModel);
  return child.get(NotebookModel);
  ```

  `SafeNotebookModel` is `@injectable()` and its `@postConstruct` initialize hook replaces the inherited lifecycle; the child container keeps the inherited property injection symbols.

## Passive output trust policy

`src/common/notebook-trust-policy.ts` decides what a webview may receive before any renderer sees output; it has no DOM or network code.

- `selectSafeOutputProjection(bundle, { workspaceTrusted })` returns a bounded discriminated `SafeOutputProjection`: `text`, `image` (PNG/JPEG only), trusted-workspace `json`, trusted-workspace passive `markdown`, or an inert `placeholder` carrying only the MIME name, byte size and a reason. Selection is representation-based, not first-item or stored-order based: validated PNG, validated JPEG, trusted semantic JSON/Markdown, then passive text; each malformed/oversized candidate falls through once and input metadata/bytes are never mutated. `passiveProjectionKey` and `selectSafeOutputAlternative` let the UI retry a different validated candidate once per candidate/revision after a browser decode failure without decoding unrelated payloads up front.
- `text/plain`, stdout/stderr and traceback MIME types (including Jupyter aliases) render as passive text in any trust mode. PNG/JPEG data must be strict base64, within 8 MiB and within 16M pixels, with dimensions read from the PNG IHDR or JPEG SOF header.
- Safe JSON requires a trusted workspace and is bounded to depth 20 and 10k nodes. Trusted Markdown is projected as inert, link-free text with HTML escaped and dangerous schemes neutralized. HTML, SVG, JavaScript/ECMAScript, VB script, widgets (`application/vnd.jupyter.widget-view+json`) and unknown MIME are never sent as active markup or raw payloads; a trusted workspace may use a passive table/text/markdown projection when available.
- In a trusted workspace `projectOutputBundle` ranks validated specialized projections ahead of passive raster/text: inert saved-widget summary (exact saved model id only), bounded animated GIF/WebP header validation (≤120 frames, ≤4 MP/frame, 8 MiB encoded, bounded cumulative work), portable `application/vnd.nuke.mesh+json` geometry (50k vertices/100k triangles/4 scalar fields, finite values, in-range integer indices, strict schema version/keys), normalized Plotly figure or simple-chart SVG projection (`parse`/`normalize` rejects prototype keys, callbacks, URLs/HTML, maps/transforms/modules, non-finite/ragged/over-limit data), and structured data-resource tables (≤64 columns/200 preview rows, precision-safe markers). Untrusted workspaces keep structured payloads inert or use passive text/image fallback. Unknown MIME stays unchanged in the original document. `trustedUserGesture` never enables active content or external loads.
- Display clipping is bounded at 64 KiB of UTF-8 text and sets `displayTruncated` only. `outputLimited` reflects execution-layer output limiting from bundle/item metadata and is independent of display clipping.
- `isSafeToAutoRender(mime, { workspaceTrusted })` and `describeOutputSupport(mime, { workspaceTrusted })` expose the same policy for docs and status surfaces.

Tests in `src/common/notebook-trust-policy.test.ts` cover trusted/untrusted behavior, representation priority across all MIME permutations, malformed/duplicate/empty candidates, display truncation versus execution truncation, deep-frozen input immutability, widget fallback, malformed base64 and headers, oversized bytes/dimensions, JSON depth/node bounds, active HTML/SVG/scripts/links, unknown MIME and support helpers.

## Markdown image trust and editing

`src/browser/workbench/cells/notebook-markdown-images.ts` and `notebook-markdown-image-service.ts` own the shared read/write resolver used by read mode and live preview:

- Image destinations are parsed and replaced with plain-text markers before the stock Markdown renderer or any DOM sees them; `supportHtml`/`isTrusted` are forced false and a shared guard keeps raw HTML tags and encoded angle brackets inert as escaped literal text in both Workbench and Classic. Code fences, inline code, escapes, nested brackets, titles, percent-encoding and math markers are preserved; external/HTML/SVG images never fetch and appear as alt text with a failure reason/Retry where actionable. Per-cell image tokens and alt labels are bounded.
- `attachment:` looks up an own key only on the current cell metadata, decodes once and validates PNG/JPEG magic, 8 MiB byte cap and 16 MP pixel cap. Bounded base64 PNG/JPEG data URIs use the same validation; unfamiliar MIME alternatives and unknown metadata are preserved.
- Workspace-relative references resolve against the saved notebook's parent inside its own workspace root with canonical URI semantics and multi-root root identity. Reads require a trusted workspace, reject absolute/UNC/drive/external/query/fragment/malformed/decoded-separator/out-of-root/symlink/non-regular/race cases, enforce bounded sizes before and after read with fingerprint rechecks, and cache only per scope/root/fingerprint/source/attachment version/trust. Cache/roots invalidate on file/trust/workspace changes, save/rename/disposal and explicit Retry. Markdown images never receive Visualizer authorizations or cause auto-copy on Save As.
- Insertion captures model/cell/source/metadata/selection state before any picker or async decode and revalidates synchronously before applying. It inserts `![alt](attachment:key)` plus base64 attachment in one grouped undoable `CellEditType.Replace` edit (preserving cell id/kind/language/outputs/internal metadata/collapse state and unknown metadata); link mode changes source only. Budgets are 8 MiB per raster, 16 MiB per-cell additions and 64 MiB per-document serialized additions; identical bytes are reused by deterministic key to avoid repeated growth. Pasted/dropped images are embed-only; one image per action; text paste and other splits are untouched.
- `NotebookMarkdownImageService` is bound once in `nuke-notebook-frontend-module.ts`; `WorkbenchMarkdownRenderer` optionally injects it.

## Live widget trust boundary

Saved widget state is passive data: only allowlisted `@jupyter-widgets/controls` models (IntSlider, FloatSlider, Checkbox, Dropdown, Button) with bounded scalar traits/labels are summarized, clearly marked **Saved widget · disconnected** with disabled native controls; unknown modules/versions/models or malformed state fall back to safe text/image. A saved model id is only a reference and never authorizes kernel traffic.

Live controls are an independent, opt-in protocol (`NOTEBOOK_WIDGET_PROTOCOL_VERSION = 1`):

- The helper observes comm traffic through one routed IOPub path alongside the batch queue, registers `comm_open` only from the current fresh execution (matching parent execute message and active run/cell origin), allowlists the five models/module version 2.x, validates traits/options/step/range/safe integers, ignores binary/custom/buffer payloads, bounds models (32), retained state (512 KiB), per-message bytes (64 KiB) and rates (10 updates/s).
- The backend supervisor owns the capability registry: `getLiveWidgets`, `setLiveWidgetsEnabled` and `updateLiveWidget` validate owner, document revision, session generation, trust and enabled state; reject stale/replayed monotonic sequences; require an idle `ready` kernel without pending input/inspection; forward only typed intents (`set-number`, `set-boolean`, `select-option`, `click`) as raw Jupyter `comm_msg` updates/custom click events, never generic execute/comm forwarding/trait patches. The helper tracks the dispatched `comm_msg` header id and corresponding kernel busy/idle status, rejects competing updates and variable inspection while pending, and emits ephemeral `widgetActivity` busy/true-false frames; the supervisor and frontend also reject inspection while widget-busy, mark widget state busy until idle, and enable that state in snapshots/events so controls disable and duplicate callbacks or silent inspection executes cannot queue (or trigger Python hooks afterward). State events carry validated model summaries and are emitted ephemerally only; they never enter notebook outputs, pins, logs, diagnostics, preferences or AI context.
- The frontend session service clears/revokes live state on trust loss (sends `revoke: true`), restart, shutdown, transport loss, model removal and session generation change; validates widget RPC schema versions and busy state; disables controls while busy/restarting/input or a widget callback is active; renders native accessible controls in the active originating cell only with read-only passive mirrors elsewhere (including current values in Results), coalesces slider commits and reverts rejected values. Placement requires a current output identity match and fails passive when outputs are cleared or replaced. Unsupported models or missing capability stay inert with the JupyterLab route.

See also [compatibility and trust](../user/compatibility.md).
